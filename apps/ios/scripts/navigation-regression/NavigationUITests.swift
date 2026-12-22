import XCTest

final class NavigationUITests: XCTestCase {
    func testListLongPressDismissDoesNotNavigateAndDeleteConfirms() {
        launch(["--compact"])
        openDrawer()
        let row = app.buttons["drawer.session.a"]
        let originalY = row.frame.minY
        row.press(forDuration: 0.65)
        let delete = app.buttons["session-list-menu.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
        screenshot("list-menu-light-below")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.45)).tap()
        XCTAssertFalse(delete.exists)
        XCTAssertTrue(row.isHittable)
        XCTAssertEqual(row.frame.minY, originalY, accuracy: 1)
        row.press(forDuration: 0.65)
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        delete.tap()
        XCTAssertTrue(app.staticTexts["删除任务？"].waitForExistence(timeout: 3))
        app.buttons["取消"].tap()
        XCTAssertTrue(row.isHittable)
        row.tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "北京明日天气")
        openDrawer()
        XCTAssertTrue(row.isSelected)
        row.press(forDuration: 0.65)
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        screenshot("list-menu-selected-row")
        delete.tap()
        app.buttons["删除"].tap()
        XCTAssertTrue(app.staticTexts["list.delete.submitted"].waitForExistence(timeout: 3))
    }

    func testListLongPressAfterScrollPreservesPosition() {
        launch(["--dark", "--long-drawer"])
        openDrawer()
        let scroll = app.scrollViews["drawer.scroll"]
        scroll.swipeUp()
        XCTAssertFalse(app.buttons["session-list-menu.delete"].exists)
        let rows = scroll.buttons.allElementsBoundByIndex.filter {
            $0.identifier.hasPrefix("drawer.session.") && $0.isHittable
                && $0.frame.minY >= scroll.frame.minY && $0.frame.maxY <= scroll.frame.maxY
        }
        guard let row = rows.last else { return XCTFail("Expected visible bottom row") }
        row.press(forDuration: 0.65)
        XCTAssertTrue(app.buttons["session-list-menu.delete"].waitForExistence(timeout: 3))
        let menu = app.buttons["session-list-menu.delete"]
        XCTAssertGreaterThanOrEqual(menu.frame.minY, app.frame.minY)
        XCTAssertLessThan(menu.frame.maxY, app.frame.maxY)
        screenshot("list-menu-dark-after-scroll")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.2)).tap()
        XCTAssertFalse(menu.exists)
        XCTAssertTrue(row.isHittable)
    }

    func testListMenuBottomRowPositionsAbove() {
        app.launchArguments = ["--list-menu-bottom", "--dark", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let row = app.buttons["edge.row"]
        XCTAssertTrue(row.waitForExistence(timeout: 3))
        let rowTop = row.frame.minY
        row.press(forDuration: 0.65)
        let delete = app.buttons["session-list-menu.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        XCTAssertLessThanOrEqual(delete.frame.maxY + 7, rowTop)
        screenshot("list-menu-dark-above")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.2)).tap()
        XCTAssertTrue(row.isHittable)
    }

    func testListMenuLandscapeStaysWithinSafeArea() {
        launch(["--landscape"])
        XCUIDevice.shared.orientation = .landscapeLeft
        openDrawer()
        let row = app.buttons["drawer.session.a"]
        if !row.isHittable { app.scrollViews["drawer.scroll"].swipeUp() }
        XCTAssertTrue(row.isHittable)
        row.press(forDuration: 0.65)
        let delete = app.buttons["session-list-menu.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertTrue(app.frame.contains(delete.frame))
        screenshot("list-menu-landscape")
        // The landscape sensor/home-indicator gutters are outside the app safe viewport.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.4)).tap()
        XCTAssertFalse(delete.exists)
        XCUIDevice.shared.orientation = .portrait
    }

    func testListMenuReducedMotionDismissesWithoutNavigation() {
        launch(["--motion-probe"])
        XCTAssertEqual(app.staticTexts["motion.state"].label, "motion:on")
        openDrawer()
        let row = app.buttons["drawer.session.a"]
        row.press(forDuration: 0.65)
        XCTAssertTrue(app.buttons["session-list-menu.delete"].waitForExistence(timeout: 3))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.2)).tap()
        XCTAssertTrue(row.isHittable)
        screenshot("list-menu-reduced-motion-dismissed")
    }

    func testListLongPressLargeTextUnavailable() {
        launch(["--compact", "--large", "--dark", "--delete-unavailable"])
        openDrawer()
        let row = app.buttons["drawer.session.a"]
        if !row.isHittable { app.scrollViews["drawer.scroll"].swipeUp() }
        XCTAssertTrue(row.isHittable)
        row.press(forDuration: 0.65)
        let delete = app.buttons["session-list-menu.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        XCTAssertFalse(delete.isEnabled)
        XCTAssertTrue(app.staticTexts["网络不可用，联网后可删除。"].exists)
        XCTAssertGreaterThanOrEqual(delete.frame.height, 44)
        screenshot("list-menu-large-dark-unavailable")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.2)).tap()
        XCTAssertFalse(delete.exists)
    }

    func testProfileRootBackCanCancelAndExit() {
        app.launchArguments = ["--profile-back", "--profile-edge", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(app.buttons["帮助与反馈"].isHittable)
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 3)
        XCTAssertTrue(app.staticTexts["profile.closed"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.staticTexts["profile.closed"].label, "clean", "The revealed home edge should keep its own color")
    }

    func testAgentDetailBackSafeAreaPreview() {
        for dark in [false, true] {
            app.launchArguments = ["--agent-settings-back", "-AppleLanguages", "(zh-Hans)"] + (dark ? ["--settings-dark"] : [])
            app.launch()
            app.buttons["home.currentAgent"].tap()
            app.buttons["agentSettings.identity"].tap()
            XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 3))
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.6))
            start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.6)),
                        withVelocity: .slow, thenHoldForDuration: 3)
            XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 3))
            app.terminate()
        }
    }

    func testSettingsFormMovesDuringEntry() {
        app.launchArguments = ["--profile-back", "--profile-form-motion", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["帮助与反馈"].tap()
        let moving = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "animated"),
                                               object: app.staticTexts["profile.form.motion"])
        XCTAssertEqual(XCTWaiter.wait(for: [moving], timeout: 3), .completed,
                       "The form should slide in with the navigation bar")
    }

    func testProfileAcceptsNextPageAfterVisibleReturn() {
        app.launchArguments = ["--profile-back", "--profile-quick-return", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let quickReturn = app.buttons["profile.quickReturn"]
        XCTAssertTrue(quickReturn.waitForExistence(timeout: 5))
        quickReturn.tap()
        XCTAssertTrue(app.staticTexts["profile.page.about"].waitForExistence(timeout: 3))
    }

    func testProfileNestedBackKeepsParentAndReopens() {
        app.launchArguments = ["--profile-back", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["帮助与反馈"].tap()
        XCTAssertTrue(app.buttons["意见反馈"].waitForExistence(timeout: 3))
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.4))
        edge.press(forDuration: 0.2, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.4)),
                   withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(app.buttons["意见反馈"].isHittable)
        app.buttons["意见反馈"].tap()
        XCTAssertTrue(app.buttons["确认放弃草稿"].waitForExistence(timeout: 3))
        // Profile must not install a gesture over feedback's draft protection.
        edgeSwipe()
        XCTAssertTrue(app.buttons["确认放弃草稿"].isHittable)
        app.buttons["确认放弃草稿"].tap()
        XCTAssertTrue(app.buttons["意见反馈"].waitForExistence(timeout: 3))
        edgeSwipe()
        XCTAssertTrue(app.buttons["帮助与反馈"].waitForExistence(timeout: 3))
        app.buttons["关于我们"].tap()
        XCTAssertTrue(app.staticTexts["profile.page.about"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["帮助与反馈"].isHittable)
        app.buttons.matching(NSPredicate(format: "label == %@ AND enabled == true", "返回")).firstMatch.tap()
        XCTAssertTrue(app.buttons["帮助与反馈"].waitForExistence(timeout: 3))
        app.buttons["关于我们"].tap()
        edgeSwipe()
        XCTAssertTrue(app.buttons["帮助与反馈"].waitForExistence(timeout: 3))
    }

    func testBackSurfacePreviewLightAndDark() {
        for dark in [false, true] {
            app.launchArguments = ["--back-preview"] + (dark ? ["--dark"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts["通用设置"].waitForExistence(timeout: 5))
            screenshot(dark ? "back-surface-dark" : "back-surface-light")
            app.terminate()
        }
    }

    func testAgentSettingsHiddenCollaboratorsAreNotUnconfigured() {
        for (name, flags) in [("light", ["--settings-compact"]),
                              ("dark", ["--settings-compact", "--settings-dark"]),
                              ("dark-large", ["--settings-dark", "--settings-large"]),
                              ("landscape", ["--landscape"])] {
            app.launchArguments = ["--agent-settings-back", "--settings-update", "--settings-collaboration-cleanup",
                                   "-AppleLanguages", "(zh-Hans)"] + flags
            app.launch()
            app.buttons["home.currentAgent"].tap()
            app.buttons["agentSettings.collaboration"].tap()
            XCTAssertTrue(app.staticTexts["协作成员暂无法显示"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["已配置协作，但部分成员暂不可见。请在电脑端查看完整配置。"].exists)
            XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
            XCTAssertFalse(app.staticTexts["部分协作配置需要在电脑端查看或处理。"].exists)
            XCTAssertFalse(app.staticTexts["尚未配置协作 Agent"].exists)
            XCTAssertFalse(app.staticTexts["研究助手"].exists, "Candidates are not evidence of selected collaborators")
            XCTAssertFalse(app.buttons["agentSettings.edit"].exists, "Hidden references must not be overwritten")
            XCTAssertFalse(app.staticTexts["电脑端设置"].exists)
            XCTAssertFalse(app.staticTexts["主助手使用这台电脑的共享配置。"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "读取时间")).firstMatch.exists)
            if flags.contains("--settings-large") || flags.contains("--landscape") { app.swipeUp() }
            screenshot("collaboration-cleanup-" + name)
            app.terminate()
        }
    }

    func testAgentSettingsEmptyCollaborationRemainsEditable() {
        app.launchArguments = ["--agent-settings-back", "--settings-update", "--settings-collaboration-empty",
                               "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        let save = app.buttons["保存"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(app.staticTexts["协作成员暂无法显示"].exists)
        XCTAssertFalse(app.staticTexts["部分协作配置需要在电脑端查看或处理。"].exists)
        let collaborator = app.buttons["agentSettings.collaborator.helper"]
        XCTAssertTrue(collaborator.waitForExistence(timeout: 5))
        collaborator.tap()
        XCTAssertTrue(save.isEnabled)
    }

    func testAgentSettingsSelectedCollaboratorsRemainVisible() {
        for flags in [[], ["--settings-collaboration-legacy"]] {
            app.launchArguments = ["--agent-settings-back", "-AppleLanguages", "(zh-Hans)"] + flags
            app.launch()
            app.buttons["home.currentAgent"].tap()
            app.buttons["agentSettings.collaboration"].tap()
            XCTAssertTrue(app.staticTexts["研究助手"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["写作助手"].exists)
            XCTAssertFalse(app.staticTexts["尚未配置协作 Agent"].exists)
            XCTAssertFalse(app.staticTexts["协作成员暂无法显示"].exists)
            XCTAssertFalse(app.staticTexts["主助手使用这台电脑的共享配置。"].exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "读取时间")).firstMatch.exists)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "更新时间")).firstMatch.exists)
            app.terminate()
        }
        // Editable collaboration opens the collaborator picker sheet directly with existing selections preserved.
        app.launchArguments = ["--agent-settings-back", "--settings-update", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        let research = app.buttons["agentSettings.collaborator.research"]
        let writing = app.buttons["agentSettings.collaborator.writing"]
        XCTAssertTrue(research.waitForExistence(timeout: 5))
        XCTAssertTrue(research.isSelected)
        XCTAssertTrue(writing.isSelected)
        XCTAssertFalse(app.staticTexts["协作成员暂无法显示"].exists)
    }

    func testAgentSettingsPartialCollaborationKeepsReturnedMembersReadOnly() {
        app.launchArguments = ["--agent-settings-back", "--settings-update", "--settings-collaboration-partial",
                               "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        XCTAssertTrue(app.staticTexts["部分协作成员暂不可见"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["研究助手"].exists)
        XCTAssertTrue(app.staticTexts["写作助手"].exists)
        XCTAssertFalse(app.staticTexts["尚未配置协作 Agent"].exists)
        XCTAssertFalse(app.buttons["agentSettings.edit"].exists)
        XCTAssertFalse(app.staticTexts["主助手使用这台电脑的共享配置。"].exists)
    }

    func testCreditsAreInlineNonInteractiveMetadata() {
        for flags in [[], ["--dark", "--large", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]] {
            app.launchArguments = ["--credits", "-AppleLanguages", "(zh-Hans)"] + flags
            app.launch()
            let entry = app.descendants(matching: .any)["credits.turn"].firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["credits.turn"].exists)
            XCTAssertFalse(app.buttons["credits.task"].exists)
            XCTAssertTrue(entry.label.contains("134.48"))
            entry.tap()
            XCTAssertFalse(app.buttons["完成"].exists)
            XCTAssertTrue(app.textFields["credits.composer"].isHittable)
            screenshot(flags.isEmpty ? "credits-inline-light" : "credits-inline-dark-large")
            app.terminate()
        }
    }
    private let app = XCUIApplication()
    override func tearDown() { app.terminate(); XCUIDevice.shared.orientation = .portrait }
    func testAgentSettingsServiceUnavailableHasContextAndAction() {
        app.launchArguments = ["--agent-settings-back", "--settings-service-unavailable", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.model"].tap()
        XCTAssertTrue(app.staticTexts["设置同步尚未开放"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.staticTexts["电脑端设置"].exists)
        XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
        XCTAssertGreaterThanOrEqual(app.buttons["agentSettings.retry"].frame.height, 44)
        XCTAssertFalse(app.buttons["agentSettings.refresh"].exists)
        screenshot("settings-service-unavailable-light")
        app.buttons["agentSettings.retry"].tap()
        XCTAssertTrue(app.staticTexts["设置同步尚未开放"].waitForExistence(timeout: 4))
        app.terminate()
        app.launchArguments += ["--settings-dark", "--settings-large"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        XCTAssertTrue(app.staticTexts["设置同步尚未开放"].waitForExistence(timeout: 4))
        app.swipeUp()
        XCTAssertTrue(app.buttons["agentSettings.retry"].isHittable)
        screenshot("settings-service-unavailable-dark-large")
    }

    func testAgentSettingsDoesNotLoopWhenRootObservesDefaults() {
        app.launchArguments = ["--agent-settings-back", "--settings-defaults-observer", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let home = app.buttons["home.currentAgent"]
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        for _ in 0..<3 {
            home.tap()
            XCTAssertTrue(app.buttons["agentSettings.identity"].waitForExistence(timeout: 3))
            app.buttons["agentSettings.identity"].tap()
            XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 3))
            let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.6))
            edge.press(forDuration: 0.2, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6)))
            XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 3))
            edge.press(forDuration: 0.2, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6)))
            XCTAssertTrue(home.waitForExistence(timeout: 3))
        }
        let count = Int(app.staticTexts["settings.defaultsRevision"].label) ?? Int.max
        XCTAssertLessThan(count, 15, "Opening settings must not continuously write defaults")
    }

    func testAgentSettingsSwipeReturnsToHomeAndEditorReturnsToSettings() {
        app.launchArguments = ["--agent-settings-back", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let home = app.buttons["home.currentAgent"]
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        home.tap()
        XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 3))
        // A slow, short drag cancels without replacing the current page.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.6))
        edge.press(forDuration: 0.2, thenDragTo: edge.withOffset(CGVector(dx: 44, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(app.buttons["agentSettings.model"].isHittable)
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.textViews.firstMatch.exists)
        XCTAssertFalse(app.buttons["保存"].exists)
        XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
        screenshot("agent-settings-readonly-detail")
        edge.press(forDuration: 0.2, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6)))
        XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 3))
        XCTAssertFalse(home.isHittable)
        edge.press(forDuration: 0.2, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6)))
        XCTAssertTrue(home.waitForExistence(timeout: 3))
        let settingsGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.buttons["agentSettings.model"])
        XCTAssertEqual(XCTWaiter.wait(for: [settingsGone], timeout: 3), .completed)
        screenshot("agent-settings-returned-home")
        home.tap()
        XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 3))
    }

    func testAgentSettingsDetailSwipeCancellationAndReentry() {
        app.launchArguments = ["--agent-settings-back", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let home = app.buttons["home.currentAgent"]
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        home.tap()
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.6))
        let shortDrag = edge.withOffset(CGVector(dx: 44, dy: 0))
        let fullDrag = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6))

        for section in ["model", "collaboration", "identity", "memory", "userProfile"] {
            let entry = app.buttons["agentSettings." + section]
            XCTAssertTrue(entry.waitForExistence(timeout: 3))
            entry.tap()
            let back = app.buttons["agentSettings.detailBack"]
            XCTAssertTrue(back.waitForExistence(timeout: 3))
            let backLeading = back.frame.minX
            edge.press(forDuration: 0.2, thenDragTo: shortDrag, withVelocity: .slow, thenHoldForDuration: 0.5)
            XCTAssertTrue(back.isHittable, "Cancelled swipe must retain the detail")
            XCTAssertFalse(entry.isHittable)
            edge.press(forDuration: 0.2, thenDragTo: fullDrag)
            XCTAssertTrue(entry.waitForExistence(timeout: 3))
            XCTAssertTrue(entry.isHittable)
            XCTAssertFalse(home.isHittable, "Detail swipe must return only one level")
            XCTAssertEqual(app.buttons["agentSettings.overviewBack"].frame.minX,
                           backLeading, accuracy: 1,
                           "The overview must return to the same navigation alignment")
            entry.tap()
            XCTAssertTrue(back.waitForExistence(timeout: 3))
            back.tap()
            XCTAssertTrue(entry.waitForExistence(timeout: 3))
            XCTAssertTrue(entry.isHittable)
        }
    }

    func testAgentSettingsAutomaticBindingShowsTextGuidanceOnly() {
        app.launchArguments = ["--agent-settings-back", "--settings-auto-binding", "--settings-compact", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["正在连接电脑上的设置…"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["agentSettings.conversationHint"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.staticTexts["agentSettings.conversationHint"].label, "如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
        XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
        XCTAssertFalse(app.staticTexts["agentSettings.receiptRevision"].exists)
        XCTAssertFalse(app.buttons["agentSettings.conversationEdit"].exists)
        XCTAssertFalse(app.staticTexts["agentSettings.conversationStatus"].exists)
        XCTAssertFalse(app.buttons["关闭结果提示"].exists)
        screenshot("agent-settings-text-guidance")
        app.buttons["agentSettings.detailBack"].tap()
        app.buttons["agentSettings.overviewBack"].tap()
        XCTAssertTrue(app.staticTexts["fixture.existingDraft"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.staticTexts["fixture.existingDraft"].label, "原有未发送内容")
        XCTAssertFalse(app.staticTexts["agentSettings.conversationStatus"].exists)
        screenshot("agent-settings-home-without-notice")
    }

    func testAgentSettingsReadOnlyStatesAndLargeDarkLayout() {
        app.launchArguments = ["--agent-settings-back", "--settings-large", "--settings-dark", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        screenshot("agent-settings-large-dark-overview")
        app.buttons["agentSettings.memory"].tap()
        XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
        XCTAssertFalse(app.textViews.firstMatch.exists)
        XCTAssertFalse(app.buttons["保存"].exists)
        XCTAssertFalse(app.buttons["agentSettings.refresh"].exists)
        screenshot("agent-settings-large-dark-memory")
        app.terminate()
        app.launchArguments = ["--agent-settings-back", "--settings-denied", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["正在连接电脑上的设置…"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["暂时无法连接设置"].waitForExistence(timeout: 25))
        XCTAssertFalse(app.staticTexts["agentSettings.mobileDeviceCode"].exists)
        XCTAssertFalse(app.staticTexts["agentSettings.content"].exists)
        screenshot("agent-settings-authorization")
    }

    func testAgentSettingsAuthorizedCollaborationSavesAfterExplicitEdit() {
        app.launchArguments = ["--agent-settings-back", "--settings-update", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        let collaborator = app.buttons["agentSettings.collaborator.helper"]
        XCTAssertTrue(collaborator.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["研究助手"].exists)
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        collaborator.tap()
        screenshot("agent-settings-collaboration-editor")
        app.buttons["保存"].tap()
        XCTAssertTrue(app.staticTexts["设置已保存"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["保存"].exists)
        XCTAssertFalse(app.buttons["agentSettings.refresh"].exists)
        XCTAssertTrue(app.buttons["agentSettings.identity"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["agentSettings.retry"].exists)
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 5))
    }

    func testAgentSettingsModelPickerCancelsAndSaves() {
        app.launchArguments = ["--agent-settings-back", "--settings-model-update", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        screenshot("agent-settings-overview-light")
        app.buttons["agentSettings.model"].tap()
        let save = app.buttons["保存"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        app.buttons.containing(.staticText, identifier: "测试模型").firstMatch.tap()
        XCTAssertTrue(save.isEnabled)
        XCTAssertFalse(app.staticTexts["思考 · 低"].exists)
        screenshot("agent-settings-model-picker")
        app.buttons["取消"].tap()
        XCTAssertTrue(app.buttons["agentSettings.model"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["设置已保存"].exists)
        app.buttons["agentSettings.model"].tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        app.buttons.containing(.staticText, identifier: "测试模型").firstMatch.tap()
        save.tap()
        XCTAssertTrue(app.staticTexts["设置已保存"].waitForExistence(timeout: 5))
    }

    func testSavedModelRefreshesOnOverviewAfterReadTimeout() {
        app.launchArguments = ["--agent-settings-back", "--settings-model-update", "-AppleLanguages", "(zh-Hans)"]
        app.launchEnvironment["SETTINGS_READBACK_TIMEOUTS"] = "1"
        app.launchEnvironment["SETTINGS_READBACK_HTTP"] = "408"
        app.launch()
        app.buttons["home.currentAgent"].tap()
        let row = app.buttons["agentSettings.model"]
        row.tap()
        app.buttons.containing(.staticText, identifier: "测试模型").firstMatch.tap()
        app.buttons["保存"].tap()

        let refreshed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "测试模型"), object: row)
        XCTAssertEqual(XCTWaiter.wait(for: [refreshed], timeout: 5), .completed)
        XCTAssertTrue(app.staticTexts["设置已保存"].exists)
        XCTAssertFalse(app.buttons["重新检查"].exists)
        app.buttons["agentSettings.overviewBack"].tap()
        XCTAssertTrue(app.buttons["home.currentAgent"].waitForExistence(timeout: 3))
        XCTAssertFalse(row.exists)
    }

    func testLateSaveReceiptPreservesIdentityAndUpdatesOverview() {
        app.launchArguments = ["--agent-settings-back", "--settings-update", "--settings-receipt-after-navigation", "-AppleLanguages", "(zh-Hans)"]
        app.launchEnvironment["SETTINGS_READBACK_TIMEOUTS"] = "2"
        app.launchEnvironment["SETTINGS_READBACK_HTTP"] = "504"
        app.launch()
        app.buttons["home.currentAgent"].tap()
        let members = app.buttons["agentSettings.collaboration"]
        members.tap()
        app.buttons["agentSettings.collaborator.helper"].tap()
        app.buttons["保存"].tap()
        XCTAssertTrue(app.staticTexts["正在等待电脑确认保存…"].waitForExistence(timeout: 5))
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["agentSettings.conversationHint"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["设置已保存"].exists)
        app.buttons["agentSettings.detailBack"].tap()
        let retry = app.buttons["重新检查"]
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["设置已保存"].exists)
        retry.tap()
        let refreshed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "3 位"), object: members)
        XCTAssertEqual(XCTWaiter.wait(for: [refreshed], timeout: 5), .completed)
    }

    func testSavedCollaboratorsCanRefreshInPlaceAfterRepeatedReadTimeouts() {
        app.launchArguments = ["--agent-settings-back", "--settings-update", "-AppleLanguages", "(zh-Hans)"]
        app.launchEnvironment["SETTINGS_READBACK_TIMEOUTS"] = "2"
        app.launchEnvironment["SETTINGS_READBACK_HTTP"] = "504"
        app.launch()
        app.buttons["home.currentAgent"].tap()
        let row = app.buttons["agentSettings.collaboration"]
        row.tap()
        app.buttons["agentSettings.collaborator.helper"].tap()
        app.buttons["保存"].tap()

        let retry = app.buttons["重新检查"]
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["设置已保存"].exists)
        XCTAssertTrue(app.staticTexts["读取超时，请确认电脑在线后重试。"].exists)
        retry.tap()
        let refreshed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "3 位"), object: row)
        XCTAssertEqual(XCTWaiter.wait(for: [refreshed], timeout: 5), .completed)
        XCTAssertFalse(retry.exists)
        XCTAssertFalse(app.buttons["保存"].exists)
    }

    func testAgentSettingsExpiredResultAndRejectedSaveOfferRetry() {
        app.launchArguments = ["--agent-settings-back", "--settings-expired-result", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["内容已过期，请刷新查看。"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["agentSettings.content"].exists)
        XCTAssertTrue(app.buttons["agentSettings.retry"].exists)
        app.terminate()

        app.launchArguments = ["--agent-settings-back", "--settings-update", "--settings-reject-update",
                               "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.collaboration"].tap()
        let collaborator = app.buttons["agentSettings.collaborator.helper"]
        XCTAssertTrue(collaborator.waitForExistence(timeout: 5))
        collaborator.tap()
        app.buttons["保存"].tap()
        XCTAssertTrue(app.staticTexts["设置已在电脑端更新，请刷新后再保存。"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["保存"].exists)
        app.buttons["重新检查"].tap()
        XCTAssertTrue(app.buttons["保存"].waitForExistence(timeout: 5))
    }

    func testAgentSettingsCompactAndLandscapeReadOnly() {
        app.launchArguments = ["--agent-settings-back", "--settings-compact", "--settings-slow-read",
                               "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        screenshot("agent-settings-375-overview")
        app.buttons["agentSettings.model"].tap()
        XCTAssertTrue(app.staticTexts["正在读取设置…"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.staticTexts["尚未配置默认模型"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["agentSettings.permission"].exists)
        XCTAssertFalse(app.buttons["保存"].exists)
        screenshot("agent-settings-model-readonly")
        app.terminate()
        app.launchArguments = ["--agent-settings-back", "--landscape", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        XCUIDevice.shared.orientation = .landscapeLeft
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.identity"].tap()
        XCTAssertTrue(app.staticTexts["agentSettings.content"].waitForExistence(timeout: 5))
        XCTAssertGreaterThan(app.windows.firstMatch.frame.width, app.windows.firstMatch.frame.height)
        XCTAssertFalse(app.buttons["agentSettings.refresh"].exists)
        screenshot("agent-settings-landscape")
    }

    func testDrawerKeepsMovingPageOnWholePixels() {
        app.launchArguments = ["--drawer-pixel-alignment"]
        app.launch()
        app.buttons["probe.open"].tap()
        let alignment = app.staticTexts["probe.pageAlignment"]
        XCTAssertTrue(alignment.waitForExistence(timeout: 3))
        XCTAssertEqual(alignment.label, "aligned")
    }

    func testDrawerOnlyActivatesContentAfterACompletedOpening() {
        app.launchArguments = ["--drawer-pixel-alignment"]
        app.launch()
        let open = app.buttons["probe.open"]
        let close = app.buttons["probe.close"]
        func expectStatus(_ value: String, on button: XCUIElement) {
            let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: button)
            XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 3), .completed,
                           "Expected \(value), observed \(String(describing: button.value))")
        }
        expectStatus("idle 0", on: open)
        app.buttons["probe.reverse"].tap()
        expectStatus("idle 0", on: open)
        open.tap()
        expectStatus("active 1", on: close)
        close.tap()
        expectStatus("idle 1", on: open)
    }

    func testDrawerPreservesChildPageAnimation() {
        let app = XCUIApplication()
        app.launchArguments = ["--drawer-child-animation"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["child.animate"].waitForExistence(timeout: 5))
        app.buttons["child.animate"].tap()
        XCTAssertEqual(app.staticTexts["child.motion"].label, "animated",
                       "The drawer must not strip inherited page-transition animations")
    }

    func testBannerSharesClaimAndSurvivesRemoval() {
        app.launchArguments = ["--checkin-banner", "--slow-claim", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let banner = app.buttons["home.dailyCheckIn"]
        let drawer = app.buttons["drawer.dailyCheckIn"]
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(banner.frame.height, 44)
        screenshot("checkin-home-banner")
        banner.tap()
        XCTAssertFalse(drawer.isEnabled)
        app.buttons["banner.toggle"].tap()
        XCTAssertFalse(banner.exists)
        XCTAssertTrue(app.staticTexts["refreshes:1"].waitForExistence(timeout: 6))
        XCTAssertTrue(drawer.label.contains("今日已领"))
        app.buttons["banner.toggle"].tap()
        XCTAssertFalse(banner.exists)
        XCTAssertTrue(drawer.isEnabled)
        XCTAssertEqual(app.staticTexts["banner.refreshes"].label, "refreshes:1")
        screenshot("checkin-home-claimed")
    }

    func testBannerHidesAfterClaim() {
        app.launchArguments = ["--checkin-banner", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let banner = app.buttons["home.dailyCheckIn"]
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        let preview = XCTAttachment(screenshot: banner.screenshot())
        preview.name = "daily-credit-banner-preview"
        preview.lifetime = .keepAlways
        add(preview)
        banner.tap()
        XCTAssertTrue(app.staticTexts["refreshes:1"].waitForExistence(timeout: 5))
        XCTAssertFalse(banner.exists)
        XCTAssertTrue(app.buttons["drawer.dailyCheckIn"].label.contains("今日已领"))
    }

    func testBannerGuestDarkLargeText() {
        app.launchArguments = ["--checkin-banner", "--guest", "--dark", "--large-font", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let banner = app.buttons["home.dailyCheckIn"]
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        XCTAssertTrue(banner.isHittable)
        XCTAssertLessThanOrEqual(banner.frame.width, 343)
        screenshot("checkin-banner-dark-large-text")
        banner.tap()
        XCTAssertTrue(app.staticTexts["logins:1"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.staticTexts["banner.refreshes"].label, "refreshes:0")
    }

    func testDeviceSwitcherOfflineSelectionRefreshAndDismissal() {
        app.launchArguments = ["--device-switcher", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let entry = app.buttons["home.deviceSwitcher"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        let offline = app.buttons["deviceSwitcher.device.offline"]
        XCTAssertTrue(offline.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["deviceSwitcher.device.locked"].isEnabled)
        app.buttons["刷新电脑列表"].tap()
        XCTAssertEqual(app.buttons["deviceSwitcher.device.online"].value as? String, "电脑离线")
        screenshot("device-switcher-light")
        offline.tap()
        XCTAssertTrue(app.staticTexts["selected:offline"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["deviceSwitcher.close"].exists)
        // The native sheet's dismissal animation must finish before opening it again.
        Thread.sleep(forTimeInterval: 0.6)
        entry.tap()
        XCTAssertTrue(app.buttons["deviceSwitcher.close"].waitForExistence(timeout: 3))
        app.buttons["deviceSwitcher.close"].tap()
        XCTAssertTrue(app.staticTexts["selected:offline"].exists)
    }

    func testDeviceSwitcherLongNamesDarkLargeText() {
        app.launchArguments = ["--device-switcher", "--dark", "--large-font", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let entry = app.buttons["home.deviceSwitcher"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        let model = app.staticTexts["switcher.model"]
        XCTAssertTrue(model.exists)
        XCTAssertLessThanOrEqual(entry.frame.maxX + 12, model.frame.minX)
        screenshot("device-switcher-long-names")
        entry.tap()
        XCTAssertTrue(app.buttons["deviceSwitcher.close"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["deviceSwitcher.device.online"].exists)
        screenshot("device-switcher-dark-large-text")
        app.buttons["deviceSwitcher.close"].tap()
    }

    func testCustomModelBadgePreservesButtonAndUpdatesForSameName() {
        for dark in [false, true] {
            for large in [false, true] {
                app.launchArguments = ["--custom-model-badge", "-AppleLanguages", "(zh-Hans)"]
                    + (dark ? ["--dark"] : []) + (large ? ["--large-font"] : [])
                app.launch()
                let button = app.buttons["customModel.button"]
                XCTAssertTrue(button.waitForExistence(timeout: 5))
                XCTAssertTrue(button.label.contains("自定义模型"))
                XCTAssertTrue(button.label.contains("Kimi K2.6 long model name"))
                XCTAssertGreaterThanOrEqual(button.frame.height, 44)
                XCTAssertLessThanOrEqual(button.frame.height, 200, "Long names must not consume the composer")
                XCTAssertLessThanOrEqual(button.frame.maxX, app.frame.maxX)
                screenshot("custom-model-\(dark ? "dark" : "light")-\(large ? "large" : "normal")")
                let customFrame = button.frame
                button.tap()
                XCTAssertEqual(app.staticTexts["customModel.taps"].label, "Taps: 1")
                XCTAssertFalse(button.label.contains("自定义模型"))
                XCTAssertTrue(button.label.contains("Kimi K2.6 long model name"))
                XCTAssertEqual(button.frame.width, customFrame.width, accuracy: 0.5)
                XCTAssertEqual(button.frame.height, customFrame.height, accuracy: 0.5)
                button.tap()
                XCTAssertEqual(app.staticTexts["customModel.taps"].label, "Taps: 2")
                XCTAssertTrue(button.label.contains("自定义模型"))
                app.terminate()
            }
        }
    }

    func testDesktopModelIconsLightAndDark() {
        for dark in [false, true] {
            app.launchArguments = ["--model-icons", "-AppleLanguages", "(zh-Hans)"] + (dark ? ["--dark"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts["Unknown"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["DeepSeek-V4-Pro"].exists)
            screenshot(dark ? "model-icons-dark" : "model-icons-light")
            app.terminate()
        }
    }

    func testModelPickerPricingLabelsAndCustomIsolation() {
        for dark in [false, true] {
            app.launchArguments = ["--model-picker", "-AppleLanguages", "(zh-Hans)"] + (dark ? ["--dark"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts["限时免费"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["订阅优先"].exists)
            XCTAssertTrue(app.staticTexts["限时5折"].exists)
            XCTAssertTrue(app.staticTexts["消耗倍率 x0.00"].exists)
            XCTAssertTrue(app.staticTexts["消耗倍率 x1.08"].exists)
            screenshot(dark ? "model-picker-pricing-dark" : "model-picker-pricing-light")
            app.buttons["modelPicker.config.MiniMax-M3@1"].tap()
            let toggle = app.switches["modelPicker.params.thinkingToggle"]
            XCTAssertTrue(toggle.waitForExistence(timeout: 3))
            XCTAssertTrue(app.buttons["modelPicker.params.effort"].exists)
            XCTAssertTrue(app.buttons["modelPicker.params.done"].exists)
            screenshot(dark ? "model-picker-params-dark" : "model-picker-params-light")
            app.buttons["modelPicker.params.close"].tap()
            let customTab = app.buttons["自定义模型"]
            XCTAssertTrue(customTab.waitForExistence(timeout: 3))
            customTab.tap()
            let customModel = app.buttons["modelPicker.choice.custom-ref@1"]
            XCTAssertTrue(customModel.waitForExistence(timeout: 3))
            XCTAssertFalse(app.staticTexts["限时免费"].exists)
            XCTAssertFalse(app.staticTexts["订阅优先"].exists)
            XCTAssertFalse(app.staticTexts["限时5折"].exists)
            XCTAssertFalse(app.staticTexts["消耗倍率 x0.00"].exists)
            customModel.tap()
            XCTAssertTrue(app.staticTexts["已完成模型选择"].waitForExistence(timeout: 3))
            app.terminate()
        }
    }

    func testLockedModelsPromptWithoutChangingSelectionOrCommitting() {
        for flags in [[], ["--dark"], ["--large-font", "--dark"], ["--compact"], ["--landscape"]] {
            app.launchArguments = ["--model-picker", "--locked-models", "-AppleLanguages", "(zh-Hans)"] + flags
            app.launch()
            let allowed = app.buttons["modelPicker.choice.glm-5.3@1"]
            let locked = app.buttons["modelPicker.choice.kimi-k3@1"]
            XCTAssertTrue(allowed.waitForExistence(timeout: 5))
            XCTAssertTrue(allowed.isSelected)
            if !locked.isHittable { app.scrollViews.firstMatch.swipeUp() }
            XCTAssertTrue(locked.isHittable)
            XCTAssertGreaterThanOrEqual(locked.frame.height, 44)
            XCTAssertEqual(locked.value as? String, "已锁定")
            screenshot("locked-models-" + flags.joined(separator: "-"))
            locked.tap()
            XCTAssertTrue(app.staticTexts["订阅解锁此模型"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["此模型仅限有效订阅用户使用，也可以切换其他可用模型继续。"].exists)
            screenshot("locked-model-prompt-" + flags.joined(separator: "-"))
            app.buttons["换个模型"].tap()
            XCTAssertFalse(locked.isSelected)
            XCTAssertTrue(allowed.isSelected)
            locked.tap()
            app.buttons["查看订阅"].tap()
            XCTAssertTrue(app.staticTexts["订阅页已打开"].waitForExistence(timeout: 4))
            XCTAssertTrue(app.staticTexts["草稿未提交"].exists)
            XCTAssertEqual(app.staticTexts["fixture.selectedModel"].label, "glm-5.3@1")
            XCTAssertFalse(locked.exists, "Purchase navigation must dismiss the picker")
            app.terminate()
        }
    }

    func testAgentSettingsLockedModelDoesNotEnableSave() {
        app.launchArguments = ["--agent-settings-back", "--settings-model-update", "--locked-models", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.buttons["home.currentAgent"].tap()
        app.buttons["agentSettings.model"].tap()
        let save = app.buttons["保存"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        app.buttons["modelPicker.choice.fixture-model@1"].tap()
        XCTAssertTrue(app.staticTexts["模型暂不可用"].waitForExistence(timeout: 3))
        app.scrollViews["lobster.alert"].buttons["换个模型"].tap()
        XCTAssertFalse(save.isEnabled)
        app.buttons["取消"].tap()
        XCTAssertFalse(app.staticTexts["设置已保存"].exists)
    }

    func testThinkingLevelSegmentsSelectAndStack() {
        for flags in [["--two-thinking-levels", "--sheet-model-picker", "--dark"], [], ["--many-thinking-levels"], ["--large-font"]] {
            app.launchArguments = ["--model-picker", "-AppleLanguages", "(zh-Hans)"] + flags
            app.launch()
            if flags.contains("--sheet-model-picker") {
                app.buttons["模型"].tap()
            }
            let config = app.buttons["modelPicker.config.glm-5.3@1"]
            XCTAssertTrue(config.waitForExistence(timeout: 5))
            config.tap()
            let thinkingSwitch = app.switches["modelPicker.params.thinkingToggle"]
            XCTAssertTrue(thinkingSwitch.waitForExistence(timeout: 3))
            XCTAssertEqual(thinkingSwitch.value as? String, "0")
            let effortButton = app.buttons["modelPicker.params.effort"]
            XCTAssertTrue(effortButton.waitForExistence(timeout: 3))
            XCTAssertEqual(effortButton.value as? String, "关闭")
            thinkingSwitch.switches.firstMatch.tap()
            let switchedOn = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: thinkingSwitch)
            XCTAssertEqual(XCTWaiter.wait(for: [switchedOn], timeout: 3), .completed)
            let originalFrame = effortButton.frame
            effortButton.tap()
            let twoLevels = flags.contains("--two-thinking-levels")
            let targetLabel = twoLevels ? "最大" : "中"
            let menuItem = app.buttons[targetLabel]
            XCTAssertTrue(menuItem.waitForExistence(timeout: 3))
            if twoLevels {
                XCTAssertTrue(app.buttons["高"].isSelected)
                XCTAssertEqual(app.buttons["高"].frame.midY, originalFrame.midY, accuracy: 2)
                screenshot("thinking-mode-sheet-options-open")
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
                XCTAssertFalse(menuItem.exists)
                XCTAssertEqual(effortButton.value as? String, "高")
                effortButton.tap()
                XCTAssertTrue(menuItem.waitForExistence(timeout: 3))
            }
            menuItem.tap()
            let updatedEffort = NSPredicate(format: "value == %@", targetLabel)
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: updatedEffort, object: effortButton)], timeout: 3), .completed)
            XCTAssertEqual(effortButton.frame, originalFrame)
            if twoLevels {
                screenshot("thinking-mode-two-levels")
                effortButton.tap()
                XCTAssertTrue(menuItem.waitForExistence(timeout: 3))
                XCTAssertTrue(menuItem.isSelected)
                XCTAssertEqual(menuItem.frame.midY, originalFrame.midY, accuracy: 2)
                screenshot("thinking-mode-max-options-open")
                menuItem.tap()
            }
            if flags.contains("--many-thinking-levels") { screenshot("thinking-mode-many-levels") }
            thinkingSwitch.switches.firstMatch.tap()
            XCTAssertEqual(thinkingSwitch.value as? String, "0")
            XCTAssertEqual(effortButton.value as? String, "关闭")
            app.buttons["modelPicker.params.close"].tap()
            XCTAssertTrue(app.buttons["modelPicker.choice.glm-5.3@1"].waitForExistence(timeout: 3))
            if flags.isEmpty {
                config.tap()
                XCTAssertTrue(thinkingSwitch.waitForExistence(timeout: 3))
                thinkingSwitch.switches.firstMatch.tap()
                app.buttons["modelPicker.params.done"].tap()
                XCTAssertTrue(app.staticTexts["已完成模型选择"].waitForExistence(timeout: 4))
            }
            app.terminate()
        }
    }

    func testModelPickerPresetRates() {
        for dark in [false, true] {
            app.launchArguments = ["--model-picker", "--presets", "-AppleLanguages", "(zh-Hans)"] + (dark ? ["--dark"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts["快速"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["消耗倍率 x0.18"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["旗舰"].exists)
            XCTAssertTrue(app.staticTexts["消耗倍率 x2.37"].exists)
            screenshot(dark ? "preset-pricing-dark" : "preset-pricing-light")
            app.buttons["自定义模型"].tap()
            XCTAssertTrue(app.staticTexts["同名自定义模型"].waitForExistence(timeout: 3))
            XCTAssertFalse(app.staticTexts["消耗倍率 x0.18"].exists)
            app.terminate()
        }
    }

    func testModelPickerPricingLargeText() {
        app.launchArguments = ["--model-picker", "--large-font", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        XCTAssertTrue(app.staticTexts["消耗倍率 x1.08"].waitForExistence(timeout: 5))
        screenshot("model-picker-pricing-large-text")
    }

    private func launch(_ flags: [String] = []) {
        app.launchArguments = flags + ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        XCTAssertTrue(app.buttons["navigation.openDrawer"].waitForExistence(timeout: 5))
    }
    private func openDrawer() {
        let button = app.buttons["navigation.openDrawer"]
        let ready = NSPredicate(format: "hittable == true AND enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: button)], timeout: 3), .completed)
        button.tap()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
            predicate: ready, object: app.buttons["drawer.menu.devices"])], timeout: 3), .completed)
    }
    private func screenshot(_ name: String) {
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = name; capture.lifetime = .keepAlways; add(capture)
    }
    func testProfileHistoryStackEdgeSwipeNeverSelectsRowsAndExitsToHome() {
        app.launchArguments = ["--profile-history-stack"]
        app.launch()
        XCTAssertTrue(app.staticTexts["stack.home"].waitForExistence(timeout: 5))
        for _ in 0..<3 {
            app.buttons["我的"].tap()
            XCTAssertTrue(app.staticTexts["stack.profile"].waitForExistence(timeout: 3))
            app.buttons["会话历史"].tap()
            XCTAssertTrue(app.staticTexts["stack.history"].waitForExistence(timeout: 3))
            app.buttons["历史会话 0"].tap()
            XCTAssertTrue(app.staticTexts["stack.detail"].waitForExistence(timeout: 3))
            edgeSwipe()
            XCTAssertTrue(app.staticTexts["stack.history"].waitForExistence(timeout: 3))
            edgeSwipe()
            XCTAssertTrue(app.staticTexts["stack.profile"].waitForExistence(timeout: 3))
            XCTAssertEqual(app.staticTexts["history.motion.frames"].label, "clean", "History must finish from the dragged position without snapping back")
            XCTAssertFalse(app.staticTexts["stack.detail"].isHittable)
            edgeSwipe()
            XCTAssertTrue(app.staticTexts["stack.home"].waitForExistence(timeout: 3))
            XCTAssertFalse(app.staticTexts["stack.detail"].isHittable)
        }
        screenshot("profile-history-return-home-safe-areas")
    }

    private func edgeSwipe() {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.3))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.3))
        start.press(forDuration: 0.05, thenDragTo: end)
    }

    func testDailyGiftClaimsInPlaceAndDoesNotOpenProfile() {
        launch()
        openDrawer()
        let gift = app.buttons["每日积分礼"]
        XCTAssertTrue(gift.waitForExistence(timeout: 5))
        gift.tap()
        let claimed = app.buttons["今日已领"]
        XCTAssertTrue(claimed.waitForExistence(timeout: 5))
        XCTAssertTrue(claimed.isEnabled)
        XCTAssertFalse(app.staticTexts["profile.title"].exists)
        XCTAssertTrue(app.otherElements.containing(NSPredicate(format: "label CONTAINS %@", "奖励到账啦")).firstMatch.exists
            || app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "奖励到账啦")).firstMatch.exists)
        screenshot("checkin-success-in-drawer")
        claimed.tap()
        XCTAssertTrue(app.staticTexts["今日已领取"].waitForExistence(timeout: 3)
            || app.otherElements.containing(NSPredicate(format: "label CONTAINS %@", "今日已领取")).firstMatch.exists)
        XCTAssertTrue(claimed.isEnabled)
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "测试用户")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["profile.title"].waitForExistence(timeout: 3))
    }

    func testPeerDestinationsAndProfileReturn() {
        launch()
        app.textFields["draft"].tap(); app.textFields["draft"].typeText("Keep draft")
        openDrawer()
        app.buttons["drawer.menu.session-history"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "会话历史")
        openDrawer()
        XCTAssertTrue(app.buttons["drawer.menu.session-history"].isSelected)
        app.buttons["drawer.menu.devices"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "我的电脑")
        openDrawer()
        screenshot("drawer-devices-light")
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "测试用户")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["profile.title"].waitForExistence(timeout: 3))
        screenshot("profile-excludes-drawer")
        // XCUITest can report retained, accessibility-hidden SwiftUI descendants
        // as existing. Assert interaction eligibility as well as the visible page.
        XCTAssertFalse(app.buttons["navigation.openDrawer"].isEnabled)
        app.buttons["返回"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "我的电脑")
        XCTAssertEqual(app.textFields["draft"].value as? String, "Keep draft")
        openDrawer(); app.buttons["drawer.menu.new-task"].tap()
        XCTAssertEqual(app.textFields["draft"].value as? String, "草稿")
    }
    func testDirectConversationAndHistoryBackUseDifferentControls() {
        launch()
        openDrawer(); app.buttons["drawer.session.a"].tap()
        XCTAssertTrue(app.buttons["navigation.openDrawer"].exists)
        openDrawer(); XCTAssertTrue(app.buttons["drawer.session.a"].isSelected)
        app.buttons["drawer.menu.session-history"].tap()
        app.buttons["打开历史会话"].tap()
        XCTAssertFalse(app.buttons["navigation.openDrawer"].exists)
        app.buttons["返回"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "会话历史")
    }
    func testSidebarAndNewConversationTextOpenDrawerButHistoryDoesNot() {
        launch()
        openDrawer()
        app.buttons["drawer.session.a"].tap()
        let message = app.textViews["conversation.message"]
        XCTAssertTrue(message.waitForExistence(timeout: 3))
        func swipeMessage() {
            message.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.15))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.4)))
            XCTAssertTrue(app.buttons["drawer.menu.devices"].waitForExistence(timeout: 3))
        }
        swipeMessage()
        screenshot("conversation-sidebar-surface")
        app.buttons["drawer.menu.new-task"].tap()
        app.buttons["conversation.sendFixture"].tap()
        swipeMessage()
        app.buttons["drawer.menu.session-history"].tap()
        app.buttons["打开历史会话"].tap()
        message.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.15))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.4)))
        // The closed drawer remains mounted; test whether it can receive input.
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
        XCTAssertTrue(app.buttons["返回"].exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.55))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)))
        XCTAssertEqual(app.staticTexts["page.title"].label, "会话历史")
        // The closed drawer remains mounted; test whether it can receive input.
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
    }

    func testContentSwipeRevealsAndMovesWholePage() {
        launch()
        let title = app.staticTexts["page.title"]
        let initialX = title.frame.minX
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.55))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.55)))
        XCTAssertTrue(app.buttons["drawer.menu.devices"].waitForExistence(timeout: 3))
        // Main content is accessibility-hidden while open; verify it returns intact.
        screenshot("drawer-push-reveal")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.55))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.55)))
        XCTAssertTrue(title.waitForExistence(timeout: 3))
        screenshot("drawer-closed-after-swipe")
        XCTAssertEqual(title.frame.minX, initialX, accuracy: 1)
        XCTAssertTrue(app.buttons["navigation.openDrawer"].isHittable)
    }

    func testContentSwipeDismissesKeyboardAndPreservesDraft() {
        launch()
        let field = app.textFields["draft"]
        field.tap()
        field.typeText("Keep draft")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.4))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.4)))
        XCTAssertTrue(app.buttons["drawer.menu.devices"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        XCTAssertEqual(field.value as? String, "Keep draft")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
    }

    func testScrollViewsKeepTheirGesturesAndVerticalContentCanOpenDrawer() {
        launch(["--gesture-fixture"])
        let horizontal = app.scrollViews["horizontal.scroll"]
        let cardX = app.staticTexts["horizontal.1"].frame.minX
        horizontal.swipeLeft()
        XCTAssertLessThan(app.staticTexts["horizontal.1"].frame.minX, cardX)
        horizontal.swipeRight()
        // The drawer is retained offscreen, so AX existence alone does not
        // indicate that a content scroll opened it. Check interaction instead.
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
        XCTAssertTrue(app.buttons["navigation.openDrawer"].isEnabled)
        let vertical = app.scrollViews["vertical.scroll"]
        let rowY = app.staticTexts["vertical.5"].frame.minY
        vertical.swipeUp()
        XCTAssertLessThan(app.staticTexts["vertical.5"].frame.minY, rowY)
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
        XCTAssertTrue(app.buttons["navigation.openDrawer"].isEnabled)
        screenshot("content-scrolling-keeps-drawer-closed")
        vertical.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: vertical.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.buttons["drawer.menu.devices"].waitForExistence(timeout: 3))
    }

    func testVerticalSwipeDoesNotOpenDrawer() {
        launch()
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.7))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.42, dy: 0.3)))
        XCTAssertTrue(app.buttons["navigation.openDrawer"].isHittable)
        // The closed drawer remains mounted; test whether it can receive input.
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
    }

    func testEdgeDragScrimAndCancelledDrag() {
        launch()
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.55))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)))
        XCTAssertTrue(app.buttons["drawer.menu.devices"].waitForExistence(timeout: 3))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.55)).tap()
        XCTAssertTrue(app.buttons["navigation.openDrawer"].waitForExistence(timeout: 3))
        // The retained button exists before the drawer dismissal animation finishes.
        let hittable = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "hittable == true"), object: app.buttons["navigation.openDrawer"])
        XCTAssertEqual(XCTWaiter.wait(for: [hittable], timeout: 3), .completed)
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.55)))
        XCTAssertTrue(app.buttons["navigation.openDrawer"].exists)
        screenshot("drawer-cancelled-drag")
        XCTAssertFalse(app.buttons["drawer.menu.devices"].isHittable)
    }
    func testCompactDarkLargeText() {
        launch(["--compact", "--dark", "--large"])
        openDrawer()
        screenshot("drawer-375-dark-large-text")
        XCTAssertTrue(app.buttons["drawer.menu.devices"].isHittable)
        app.buttons["drawer.menu.devices"].tap()
        openDrawer()
        XCTAssertTrue(app.buttons["drawer.menu.devices"].isSelected)
        app.buttons["drawer.menu.devices"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "我的电脑")
    }
    func testReducedMotionStillSupportsMenuAndDismissal() {
        launch(["--motion-probe"])
        XCTAssertEqual(app.staticTexts["motion.state"].label, "motion:on")
        openDrawer()
        app.buttons["drawer.menu.devices"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "我的电脑")
        openDrawer()
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.55)).tap()
        screenshot("reduced-motion-dismissed")
        XCTAssertTrue(app.buttons["navigation.openDrawer"].isHittable)
    }
    func testHistoryBackSwipeCanCancelAndReturnToCatalog() {
        launch()
        openDrawer()
        app.buttons["drawer.menu.session-history"].tap()
        app.buttons["打开历史会话"].tap()
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.55))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.55)),
                    withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertEqual(app.staticTexts["page.title"].label, "北京明日天气")
        XCTAssertTrue(app.buttons["返回"].isHittable)
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)),
                    withVelocity: .slow, thenHoldForDuration: 0.5)
        let returned = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "会话历史"),
                                                object: app.staticTexts["page.title"])
        XCTAssertEqual(XCTWaiter.wait(for: [returned], timeout: 3), .completed)
        XCTAssertEqual(app.staticTexts["page.title"].label, "会话历史")
        app.buttons["打开历史会话"].tap()
        XCTAssertTrue(app.buttons["返回"].isHittable)
        app.buttons["返回"].tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "会话历史")
    }
    func testRetainedHistoryDetailNeverFlashesBackAfterSwipe() {
        app.launchArguments = ["--retained-history-back"]
        app.launch()
        let open = app.buttons["打开历史会话"]
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        for _ in 0..<2 {
            open.tap()
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.015, dy: 0.55))
            start.press(forDuration: 0.05,
                        thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)),
                        withVelocity: .slow, thenHoldForDuration: 0.5)
            XCTAssertTrue(open.isHittable)
            XCTAssertEqual(app.staticTexts["swipe.frames"].label, "clean")
        }
        open.tap()
        XCTAssertTrue(app.buttons["返回"].isHittable)
        app.buttons["返回"].tap()
        XCTAssertTrue(open.isHittable)
    }
    func testHistoryBackUnderlayPreview() {
        for flags in [["--history-back-preview"], ["--history-back-preview", "--dark"]] {
            launch(flags)
            openDrawer(); app.buttons["drawer.menu.session-history"].tap()
            app.buttons["打开历史会话"].tap()
            screenshot(flags.contains("--dark") ? "history-back-underlay-dark" : "history-back-underlay-light")
            XCTAssertTrue(app.buttons["返回"].isHittable)
            XCTAssertFalse(app.buttons["navigation.openDrawer"].exists)
            app.terminate()
        }
    }
    func testShowMoreAppendsInDrawerOnlyWhenThereIsAnotherPage() {
        for flags in [[], ["--five-recents"], ["--five-recents", "--more-recents"]] {
            launch(flags)
            openDrawer()
            let hasMore = flags.contains("--more-recents")
            XCTAssertEqual(app.buttons["drawer.timeline.showMore"].exists, hasMore)
            if hasMore {
                app.buttons["drawer.timeline.showMore"].tap()
                XCTAssertTrue(app.buttons["drawer.session.more"].isHittable)
                XCTAssertFalse(app.buttons["drawer.timeline.showMore"].exists)
            }
            app.terminate()
        }
    }
    func testAgentScopeLoadsMoreInlineAndCanCreateFromEmptyScope() {
        for flags in [["--agent-groups", "--compact"], ["--agent-groups", "--dark"]] {
            launch(flags)
            openDrawer()
            XCTAssertTrue(app.buttons["drawer.agent.main"].exists)
            XCTAssertTrue(app.buttons["drawer.agent.data"].exists)
            screenshot(flags.contains("--dark") ? "agent-groups-dark" : "agent-groups-compact")
            app.buttons["drawer.agent.main"].tap()
            XCTAssertTrue(app.buttons["drawer.session.a"].exists)
            app.buttons["drawer.agent.more.main"].tap()
            XCTAssertTrue(app.buttons["drawer.session.agent-more"].isHittable)
            XCTAssertFalse(app.buttons["drawer.agent.more.main"].exists)
            app.buttons["drawer.agent.data"].tap()
            XCTAssertFalse(app.buttons["drawer.session.a"].exists)
            app.buttons["向 数据分析助手 发起任务"].tap()
            XCTAssertEqual(app.textFields["draft"].value as? String, "data")
            app.terminate()
        }
    }

    func testEmptyAgentRemainsStableDuringBackgroundRefresh() {
        launch(["--agent-groups", "--agent-refreshing"])
        openDrawer()
        app.buttons["drawer.agent.data"].tap()
        XCTAssertTrue(app.staticTexts["暂无任务"].exists)
        XCTAssertFalse(app.staticTexts["正在同步任务…"].exists)
        XCTAssertTrue(app.buttons["向 数据分析助手 发起任务"].isEnabled)
    }

    func testDrawerPinsMenuAndAccountWhileTasksScroll() {
        for flags in [["--compact", "--short-drawer"], ["--dark"]] {
            launch(flags + ["--agent-groups", "--long-drawer"])
            openDrawer()
            let scroll = app.scrollViews["drawer.scroll"]
            let menu = app.buttons["drawer.menu.devices"]
            let account = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "测试用户")).firstMatch
            let menuY = menu.frame.minY
            let accountY = account.frame.minY
            XCTAssertTrue(app.buttons["drawer.session.a"].isHittable)
            screenshot(flags.contains("--dark") ? "drawer-fixed-dark" : "drawer-fixed-375")
            scroll.swipeUp()
            XCTAssertFalse(app.buttons["drawer.session.a"].isHittable)
            XCTAssertEqual(menu.frame.minY, menuY, accuracy: 1)
            XCTAssertEqual(account.frame.minY, accountY, accuracy: 1)
            for id in ["new-task", "session-history", "devices"] {
                XCTAssertTrue(app.buttons["drawer.menu.\(id)"].isHittable)
            }
            guard let task = scroll.buttons.allElementsBoundByIndex.first(where: {
                $0.identifier.hasPrefix("drawer.session.")
                    && $0.frame.minY >= scroll.frame.minY && $0.frame.maxY <= scroll.frame.maxY
                    && $0.frame.height >= 44 && $0.isHittable
            }) else { XCTFail("A complete task row should remain reachable"); return }
            let taskID = task.identifier
            let taskY = task.frame.minY
            screenshot(flags.contains("--dark") ? "drawer-fixed-scrolled-dark" : "drawer-fixed-scrolled-375")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            openDrawer()
            XCTAssertEqual(app.buttons[taskID].frame.minY, taskY, accuracy: 1)
            app.buttons[taskID].tap()
            openDrawer()
            XCTAssertTrue(app.buttons[taskID].isSelected)
            XCTAssertEqual(app.buttons[taskID].frame.minY, taskY, accuracy: 1)
            menu.tap()
            XCTAssertEqual(app.staticTexts["page.title"].label, "我的电脑")
            app.terminate()
        }
    }

    func testDatedDrawerKeepsPositionAcrossTwoPagesAndReopening() {
        launch(["--dated-drawer", "--current-menu"])
        openDrawer()
        let scroll = app.scrollViews["drawer.scroll"]
        let more = scroll.buttons["drawer.timeline.showMore"]
        for title in ["今天", "昨天", "2–7 天前"] { XCTAssertTrue(scroll.staticTexts[title].isHittable, title) }
        screenshot("drawer-history-top")
        func scrollToEnd(_ last: XCUIElement) {
            for _ in 0..<12 {
                if last.isHittable { break }
                scroll.swipeUp()
            }
            scroll.swipeUp()
            XCTAssertTrue(last.isHittable)
        }
        for lastID in [24, 49] {
            let last = scroll.buttons["drawer.session.dated-\(lastID)"]
            scrollToEnd(more)
            let y = last.frame.minY
            more.tap()
            XCTAssertTrue(last.isHittable)
            XCTAssertEqual(last.frame.minY, y, accuracy: 1)
            XCTAssertTrue(app.buttons["drawer.menu.devices"].isHittable)
        }
        let oldest = scroll.buttons["drawer.session.dated-56"]
        scrollToEnd(oldest)
        XCTAssertFalse(more.exists)
        let y = oldest.frame.minY
        scroll.swipeUp()
        XCTAssertEqual(oldest.frame.minY, y, accuracy: 1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        openDrawer()
        XCTAssertEqual(oldest.frame.minY, y, accuracy: 1)
        screenshot("drawer-history-bottom")
    }

    func testDrawerSearchRemainsAvailableAfterScrolling() {
        launch(["--current-menu", "--long-drawer", "--agent-groups"])
        app.buttons["navigation.openDrawer"].tap()
        let search = app.buttons["drawer.menu.search-task"]
        XCTAssertTrue(search.waitForExistence(timeout: 3))
        let searchY = search.frame.minY
        screenshot("drawer-fixed-current-menu")
        app.scrollViews["drawer.scroll"].swipeUp()
        XCTAssertEqual(search.frame.minY, searchY, accuracy: 1)
        XCTAssertTrue(search.isHittable)
        screenshot("drawer-fixed-current-menu-scrolled")
        search.tap()
        XCTAssertEqual(app.staticTexts["page.title"].label, "搜索任务")
    }

    func testDrawerLowHeightAndLargeTextKeepContentReachable() {
        for flags in [["--landscape"], ["--compact", "--short-drawer", "--large", "--dark"]] {
            launch(flags + ["--long-drawer", "--agent-groups"])
            if flags.contains("--landscape") { XCUIDevice.shared.orientation = .landscapeLeft }
            openDrawer()
            let scroll = app.scrollViews["drawer.scroll"]
            let menu = app.buttons["drawer.menu.new-task"]
            let menuY = menu.frame.minY
            let account = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "测试用户")).firstMatch
            let accountY = account.frame.minY
            scroll.swipeUp()
            XCTAssertTrue(!menu.isHittable || menu.frame.minY < menuY - 20,
                          "The menu must join the scroll when pinning would crowd out tasks")
            XCTAssertTrue(scroll.buttons.allElementsBoundByIndex.contains {
                $0.identifier.hasPrefix("drawer.session.")
                    && $0.frame.minY >= scroll.frame.minY && $0.frame.maxY <= scroll.frame.maxY
                    && $0.frame.height >= 44 && $0.isHittable
            })
            XCTAssertEqual(account.frame.minY, accountY, accuracy: 1)
            XCTAssertTrue(account.isHittable)
            screenshot(flags.contains("--landscape") ? "drawer-scroll-landscape" : "drawer-scroll-large-text")
            account.tap()
            XCTAssertTrue(app.staticTexts["profile.title"].waitForExistence(timeout: 3))
            app.terminate()
            XCUIDevice.shared.orientation = .portrait
        }
    }

    func testGuestDrawerKeepsMenuAndLoginReachable() {
        launch(["--guest", "--compact", "--short-drawer"])
        openDrawer()
        XCTAssertTrue(app.buttons["drawer.menu.devices"].isHittable)
        XCTAssertFalse(app.buttons["drawer.agent.main"].exists)
        let login = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "登录")).firstMatch
        XCTAssertTrue(login.isHittable)
        login.tap()
        XCTAssertTrue(app.staticTexts["profile.title"].waitForExistence(timeout: 3))
    }

    func testLandscapeDrawer() {
        launch(["--landscape"])
        XCUIDevice.shared.orientation = .landscapeLeft
        openDrawer()
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        screenshot("drawer-landscape")
        XCTAssertTrue(app.buttons["drawer.menu.new-task"].isHittable)
    }
}
