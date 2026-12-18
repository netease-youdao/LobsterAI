import XCTest

final class SyncStateUITests: XCTestCase {
    func testNewTaskDesktopPermission() {
        let app = XCUIApplication()
        app.launchArguments = ["--home-banner", "--permissions", "--desktop-read-only", "--permission-reset", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let button = app.buttons["home.permission"]
        XCTAssertTrue(button.waitForExistence(timeout: 8))
        XCTAssertEqual(button.value as? String, "仅可查看")
        capture(app, name: "desktop-read-only")
        button.tap()
        let write = app.buttons["permission.workspace-write"]
        XCTAssertTrue(write.waitForExistence(timeout: 4))
        XCTAssertFalse(app.staticTexts["跟随桌面"].exists)
        XCTAssertTrue(app.buttons["permission.read-only"].isSelected)
        capture(app, name: "desktop-read-only-options")
        write.tap()
        XCTAssertTrue(button.waitForExistence(timeout: 4))
        XCTAssertEqual(button.value as? String, "工作区内修改")
        app.buttons["review.newTask"].tap()
        XCTAssertEqual(button.value as? String, "仅可查看")
    }

    func testNewTaskPermission() {
        let app = XCUIApplication()
        app.launchArguments = ["--home-banner", "--permissions", "--permission-delayed", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let button = app.buttons["home.permission"]
        let sync = app.buttons["review.syncPermission"]
        XCTAssertTrue(sync.waitForExistence(timeout: 8))
        XCTAssertFalse(button.exists)
        capture(app, name: "before-default-sync")
        sync.tap()
        XCTAssertTrue(button.waitForExistence(timeout: 4))
        XCTAssertEqual(button.value as? String, "仅可查看")
        capture(app, name: "after-default-sync")
    }

    func testAppliedPermissionWaitsForSnapshot() {
        let app = XCUIApplication()
        app.launchArguments = ["--permissions", "--permission-loading", "--permission-lag", "--body-status=succeeded"]
        app.launch()
        let button = app.buttons["conversation.permission"]
        XCTAssertTrue(button.waitForExistence(timeout: 8))
        app.buttons["review.receipt"].tap()
        XCTAssertFalse(button.isEnabled)
        XCTAssertEqual(button.value as? String, "正在加载")
        app.buttons["review.snapshot"].tap()
        XCTAssertTrue(button.isEnabled)
        XCTAssertEqual(button.value as? String, "仅可查看")
    }

    func testPermissionSyncTimeoutOnlyShowsToast() {
        let app = XCUIApplication()
        app.launchArguments = ["--permissions", "--permission-loading", "--permission-lag", "--body-status=succeeded"]
        app.launch()
        let button = app.buttons["conversation.permission"]
        XCTAssertTrue(button.waitForExistence(timeout: 8))
        app.buttons["review.receipt"].tap()
        let toast = app.staticTexts["权限同步超时，请刷新会话"]
        XCTAssertTrue(toast.waitForExistence(timeout: 14))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(button.isEnabled)
        XCTAssertEqual(button.value as? String, "工作区内修改")
        XCTAssertTrue(toast.waitForNonExistence(timeout: 5))
    }

    func testPermissionLoadingKeepsSlot() {
        let app = XCUIApplication()
        app.launchArguments = ["--permissions", "--permission-loading", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let button = app.buttons["conversation.permission"]
        XCTAssertTrue(button.waitForExistence(timeout: 8))
        XCTAssertFalse(button.isEnabled)
        XCTAssertEqual(button.value as? String, "正在加载")
        XCTAssertEqual(button.frame.width, 40, accuracy: 1)
        XCTAssertLessThanOrEqual(button.frame.maxX, app.buttons["composer.voiceButton"].frame.minX + 1)
        capture(app, name: "permission-loading")
    }

    func testPermissionConfirmation() {
        let app = XCUIApplication()
        app.launchArguments = ["--permissions", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let chip = app.buttons["conversation.permission"]
        XCTAssertTrue(chip.waitForExistence(timeout: 8))
        let voice = app.buttons["composer.voiceButton"]
        XCTAssertTrue(voice.exists)
        XCTAssertLessThanOrEqual(chip.frame.maxX, voice.frame.minX + 1)
        XCTAssertLessThan(voice.frame.maxX, app.frame.maxX)
        capture(app, name: "permission-toolbar")
        chip.tap()
        let full = app.buttons["permission.danger-full-access"]
        XCTAssertTrue(full.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["permission.read-only"].exists)
        XCTAssertTrue(app.buttons["permission.workspace-write"].exists)
        capture(app, name: "permission-options")
        full.tap()
        let cancel = app.buttons["permission.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["permission.enable"].exists)
        capture(app, name: "permission-confirm")
        cancel.tap()
        XCTAssertTrue(full.waitForExistence(timeout: 4))
    }

    func testPermissionCompactAndLegacy() {
        let app = XCUIApplication()
        app.launchArguments = ["--compact", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let voice = app.buttons["composer.voiceButton"]
        XCTAssertTrue(voice.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["conversation.permission"].exists)
        app.terminate()
        app.launchArguments.append("--permissions")
        app.launch()
        let permission = app.buttons["conversation.permission"]
        XCTAssertTrue(permission.waitForExistence(timeout: 8))
        XCTAssertTrue(voice.isHittable && permission.isHittable)
        XCTAssertLessThanOrEqual(permission.frame.maxX, voice.frame.minX + 1)
        capture(app, name: "compact-toolbar")
        permission.tap()
        let active = app.buttons["permission.workspace-write"]
        XCTAssertTrue(active.waitForExistence(timeout: 4))
        XCTAssertTrue(active.isSelected)
        active.tap()
        XCTAssertTrue(permission.waitForExistence(timeout: 4))
    }

    func testPermissionDark() {
        let app = XCUIApplication()
        app.launchArguments = ["--permissions", "--dark", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let chip = app.buttons["conversation.permission"]
        XCTAssertTrue(chip.waitForExistence(timeout: 8))
        capture(app, name: "dark-toolbar")
        chip.tap()
        let full = app.buttons["permission.danger-full-access"]
        XCTAssertTrue(full.waitForExistence(timeout: 4))
        capture(app, name: "dark-options")
        full.tap()
        XCTAssertTrue(app.buttons["permission.cancel"].waitForExistence(timeout: 4))
        capture(app, name: "dark-confirm")
    }

    private let notice = "任务状态暂未更新，请稍后查看。"

    func testCloudSharingRefusalRetryAndRememberedChoice() {
        let app = XCUIApplication()
        app.launchArguments = ["--cloud-sharing", UUID().uuidString, "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        XCTAssertTrue(app.buttons["允许使用"].waitForExistence(timeout: 8))
        capture(app, name: "cloud-sharing-first-entry")
        app.buttons["暂不允许"].tap()
        app.terminate()
        app.launch()
        let draft = app.textViews.firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["conversation.permission"].exists)
        draft.tap()
        draft.typeText("Hello LobsterAI")
        app.buttons["发送"].tap()
        XCTAssertTrue(app.buttons["允许并发送"].waitForExistence(timeout: 4))
        capture(app, name: "cloud-sharing-confirm-send")
        app.buttons["暂不允许"].tap()
        XCTAssertEqual(draft.value as? String, "Hello LobsterAI")
        XCTAssertFalse(app.staticTexts["review.submitted"].exists)
        app.buttons["发送"].tap()
        app.buttons["允许并发送"].tap()
        XCTAssertTrue(app.staticTexts["review.submitted"].waitForExistence(timeout: 4))
        app.terminate()
        app.launch()
        XCTAssertTrue(draft.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["允许使用"].exists)
        XCTAssertTrue(app.buttons["发送"].isHittable)
    }

    func testHistoryListLongPressDoesNotOpenConversation() {
        let app = XCUIApplication()
        app.launchArguments = ["--catalog", "--catalog-menu", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let row = app.buttons["history.session.review-0"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        let y = row.frame.minY
        row.press(forDuration: 0.65)
        let delete = app.buttons["session-list-menu.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 3))
        XCTAssertEqual(app.staticTexts["review.openedListSession"].label, "")
        capture(app, name: "history-list-delete-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.2)).tap()
        XCTAssertFalse(delete.exists)
        XCTAssertTrue(row.isHittable)
        XCTAssertEqual(row.frame.minY, y, accuracy: 1)
        row.tap()
        XCTAssertEqual(app.staticTexts["review.openedListSession"].label, "review-0")
    }

    func testReplyFooterAppearsOnlyOnFinalReplyAfterCompletion() {
        for options in [[], ["--footer-text-only"]] {
            let app = XCUIApplication()
            app.launchArguments = ["--reply-footer"] + options
            app.launch()
            XCTAssertTrue(app.staticTexts["最终报告已整理完成。"].waitForExistence(timeout: 10))
            XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 0)
            XCTAssertFalse(app.staticTexts["最终模型"].exists)
            XCTAssertTrue(app.buttons["复制消息"].exists, "User message actions stay available")

            app.buttons["完成测试任务"].tap()
            XCTAssertTrue(app.buttons["复制回复"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 1)
            XCTAssertTrue(app.staticTexts["最终模型"].exists)
            XCTAssertFalse(app.staticTexts["过程模型甲"].exists)
            XCTAssertFalse(app.staticTexts["过程模型乙"].exists)
            if options.isEmpty {
                app.buttons["执行过程"].tap()
                XCTAssertTrue(app.staticTexts["先读取资料。"].waitForExistence(timeout: 5))
                XCTAssertTrue(app.staticTexts["继续整理内容。"].exists)
                XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 1, "Expanded intermediate replies have no footer")
                XCTAssertFalse(app.staticTexts["过程模型甲"].exists)
                XCTAssertFalse(app.staticTexts["过程模型乙"].exists)
                app.buttons["执行过程"].tap()
            }
            app.buttons["复制回复"].tap()
            XCTAssertTrue(app.buttons["已复制"].waitForExistence(timeout: 3))
            capture(app, name: options.isEmpty ? "final-reply-footer" : "text-only-final-footer")
            app.terminate()
        }
    }

    func testCompletedHistoryKeepsOnlyFinalReplyFooter() {
        let app = XCUIApplication()
        app.launchArguments = ["--reply-footer", "--footer-completed"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["复制回复"].waitForExistence(timeout: 10))
        app.buttons["执行过程"].tap()
        XCTAssertTrue(app.staticTexts["先读取资料。"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 1)
        XCTAssertTrue(app.staticTexts["最终模型"].exists)
        XCTAssertFalse(app.staticTexts["过程模型甲"].exists)
        XCTAssertFalse(app.staticTexts["过程模型乙"].exists)
        capture(app, name: "history-expanded-final-footer")
    }

    func testCompletedProcessWithoutFinalAnswerHasNoIntermediateFooter() {
        let app = XCUIApplication()
        app.launchArguments = ["--reply-footer", "--footer-no-answer"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["继续整理内容。"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 0)
        app.buttons["完成测试任务"].tap()
        XCTAssertTrue(app.buttons["执行过程"].waitForExistence(timeout: 5))
        app.buttons["执行过程"].tap()
        XCTAssertTrue(app.staticTexts["先读取资料。"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "复制回复").count, 0)
        XCTAssertFalse(app.staticTexts["过程模型甲"].exists)
        XCTAssertFalse(app.staticTexts["过程模型乙"].exists)
    }

    func testDrawerRepeatedConversationReplacement() {
        let app = XCUIApplication()
        app.launchArguments = ["--drawer", "--drawer-switch", "--drawer-chrome-probe", "--drawer-markdown", "--body-status=succeeded"]
        app.launch()
        defer { app.terminate() }
        for _ in 0..<3 {
            let menu = app.buttons.matching(identifier: "navigation.openDrawer").allElementsBoundByIndex.first { $0.isHittable }
            XCTAssertNotNil(menu)
            menu?.tap()
            app.buttons["review.openSession"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["conversation.currentAgent"].waitForExistence(timeout: 10))
            app.buttons.matching(identifier: "navigation.openDrawer").allElementsBoundByIndex.first { $0.isHittable }?.tap()
            app.buttons["review.currentSession"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["conversation.currentAgent"].isHittable)
        }
        capture(app, name: "production-repeated-session-switch")
    }

    func testDrawerSelectedProductionConversationCanReopenDrawer() {
        let app = XCUIApplication()
        app.launchArguments = ["--drawer", "--drawer-route", "--drawer-markdown", "--drawer-list-bounce", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        defer { app.terminate() }
        let menu = app.buttons["navigation.openDrawer"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        app.buttons["review.openSession"].tap()
        XCTAssertEqual(app.staticTexts["review.drawerMotion"].label, "animated")
        XCTAssertTrue(app.descendants(matching: .any)["conversation.currentAgent"].waitForExistence(timeout: 10))
        let markdown = app.webViews.firstMatch
        XCTAssertTrue(markdown.waitForExistence(timeout: 15))
        markdown.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: markdown.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(app.staticTexts["review.drawer"].waitForExistence(timeout: 3))
        capture(app, name: "production-selected-conversation-drawer")
    }

    func testProductionMarkdownSwipeOpensDrawer() {
        let app = XCUIApplication()
        app.launchArguments = ["--drawer", "--drawer-markdown", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        defer { app.terminate() }
        let markdown = app.webViews.firstMatch
        XCTAssertTrue(markdown.waitForExistence(timeout: 15))
        markdown.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: markdown.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["review.drawer"].waitForExistence(timeout: 3))
        capture(app, name: "production-markdown-drawer")
    }

    func testProductionConversationListOpensDrawer() {
        let app = XCUIApplication()
        app.launchArguments = ["--drawer", "--body-status=succeeded", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["navigation.openDrawer"].waitForExistence(timeout: 10))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["review.drawer"].waitForExistence(timeout: 3))
        capture(app, name: "production-conversation-drawer")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["navigation.openDrawer"].waitForExistence(timeout: 3))
        capture(app, name: "production-conversation-closed")
        XCTAssertFalse(app.staticTexts["review.drawer"].isHittable)
        let visibleMenu = app.buttons.matching(identifier: "navigation.openDrawer").allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(visibleMenu)
        visibleMenu?.tap()
        XCTAssertTrue(app.staticTexts["review.drawer"].waitForExistence(timeout: 3))
    }


    func testTaskRecordMenuKeepsArtifactsAndDeleteWithoutAgentSettings() {
        let app = XCUIApplication()
        app.launchArguments = ["--historical", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        defer { app.terminate() }
        let header = app.descendants(matching: .any)["conversation.currentAgent"]
        XCTAssertTrue(header.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["conversation.currentAgent"].exists)

        let menuButton = app.buttons["conversation.menu"]
        XCTAssertTrue(menuButton.waitForExistence(timeout: 5))
        XCTAssertTrue(menuButton.isHittable)
        menuButton.tap()
        let artifacts = app.buttons["conversation.menu.artifacts"]
        XCTAssertTrue(artifacts.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["conversation.menu.delete"].exists)
        XCTAssertFalse(app.buttons["conversation.menu.agentSettings"].exists)
        XCTAssertFalse(app.buttons["Agent 设置"].exists)
        artifacts.tap()
        XCTAssertTrue(app.staticTexts["产物"].waitForExistence(timeout: 5))
    }

    func testAgentManagementOpensAndReturnsFromSettings() {
        for multipleAgents in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--agent-management", "-AppleLanguages", "(zh-Hans)"]
            if multipleAgents { app.launchArguments.append("--multiple-agents") }
            app.launch()
            defer { app.terminate() }

            if multipleAgents {
                let currentAgent = app.buttons["home.currentAgent"]
                XCTAssertTrue(currentAgent.waitForExistence(timeout: 5))
                currentAgent.tap()
                XCTAssertTrue(app.staticTexts["选择 Agent"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.textFields["agentPicker.search"].exists)
                XCTAssertFalse(app.staticTexts["自定义 Agent"].exists)
                XCTAssertFalse(app.staticTexts["默认"].exists)
                XCTAssertFalse(app.staticTexts["默认模型 · Kimi K2.6"].exists)
                capture(app, name: "agent-picker-compact")
                let pickerSettings = app.buttons["agentPicker.settings.main"]
                XCTAssertTrue(pickerSettings.waitForExistence(timeout: 5))
                pickerSettings.tap()
                let pickerBack = app.buttons["agentSettings.overviewBack"]
                XCTAssertTrue(pickerBack.waitForExistence(timeout: 5))
                pickerBack.tap()
                XCTAssertTrue(pickerSettings.waitForExistence(timeout: 5))
                app.buttons["agentPicker.close"].tap()
            }

            let drawer = app.buttons["navigation.openDrawer"]
            XCTAssertTrue(drawer.waitForExistence(timeout: 5))
            drawer.tap()
            if multipleAgents {
                let directory = app.buttons["drawer.agents.all"]
                XCTAssertTrue(directory.waitForExistence(timeout: 5))
                directory.tap()
                let settings = app.buttons["drawer.allAgents.settings.main"]
                XCTAssertTrue(settings.waitForExistence(timeout: 5))
                capture(app, name: "drawer-all-agents")
                settings.tap()
                let back = app.buttons["agentSettings.overviewBack"]
                XCTAssertTrue(back.waitForExistence(timeout: 5))
                XCTAssertTrue(app.buttons["agentSettings.identity"].exists)
                back.tap()
                XCTAssertTrue(settings.waitForExistence(timeout: 5))
            } else {
                XCTAssertTrue(app.staticTexts["暂无任务"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.buttons["drawer.agents.all"].exists)
                XCTAssertFalse(app.buttons["drawer.singleAgent.main"].exists)
                XCTAssertFalse(app.buttons["向 主 Agent 发起任务"].exists)
            }
        }

        let manyApp = XCUIApplication()
        manyApp.launchArguments = ["--agent-management", "--many-agents", "-AppleLanguages", "(zh-Hans)"]
        manyApp.launch()
        defer { manyApp.terminate() }
        let currentAgent = manyApp.buttons["home.currentAgent"]
        XCTAssertTrue(currentAgent.waitForExistence(timeout: 5))
        currentAgent.tap()
        XCTAssertTrue(manyApp.staticTexts["选择 Agent"].waitForExistence(timeout: 5))
        let searchField = manyApp.textFields["agentPicker.search"]
        XCTAssertTrue(searchField.waitForExistence(timeout: 5))
        XCTAssertFalse(manyApp.staticTexts["自定义 Agent"].exists)
        XCTAssertFalse(manyApp.staticTexts["默认"].exists)
        capture(manyApp, name: "agent-picker-searchable")
        searchField.tap()
        searchField.typeText("文件")
        XCTAssertTrue(manyApp.buttons["agentPicker.choice.files"].waitForExistence(timeout: 5))
        XCTAssertFalse(manyApp.buttons["agentPicker.choice.research"].exists)
        manyApp.buttons["agentPicker.choice.files"].tap()
        XCTAssertTrue(manyApp.buttons["home.currentAgent"].waitForExistence(timeout: 5))
        XCTAssertFalse(manyApp.staticTexts["选择 Agent"].exists)
    }


    func testHomeBannerComposition() {
        let app = XCUIApplication()
        app.launchArguments = ["--home-banner", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let banner = app.buttons["home.dailyCheckIn"]
        let close = app.buttons["home.dailyCheckIn.close"]
        let cards = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'home.capability.'"))
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let denyNotifications = springboard.buttons["不允许"]
        if denyNotifications.waitForExistence(timeout: 3) { denyNotifications.tap() }
        XCTAssertTrue(cards.firstMatch.exists)
        for card in cards.allElementsBoundByIndex {
            XCTAssertLessThanOrEqual(card.frame.maxY, banner.frame.minY)
        }
        XCTAssertTrue(banner.isHittable)
        XCTAssertTrue(close.isHittable)
        capture(app, name: "home-warm-banner-composition")
        close.tap()
        XCTAssertFalse(banner.exists)
        XCTAssertFalse(close.exists)
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(banner.exists)
        XCTAssertFalse(close.exists)
        app.terminate()
        app.launch()
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(close.isHittable)
        app.terminate()
    }

    private func capture(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways; add(shot)
    }

    private func rotateToLandscape(_ app: XCUIApplication) {
        XCUIDevice.shared.orientation = .landscapeLeft
        let rotated = NSPredicate { _, _ in
            let frame = app.windows.firstMatch.frame
            return frame.width > frame.height
        }
        expectation(for: rotated, evaluatedWith: app)
        waitForExpectations(timeout: 10)
    }

    private func review(_ mode: String) {
        let app = XCUIApplication()
        for theme in ["light", "dark", "large"] {
            let stateArgs: [String]
            let text: String
            switch mode {
            case "sync": stateArgs = ["--stalled"]; text = notice
            case "failure": stateArgs = ["--failure"]; text = "尚未获取错误详情"
            case "history": stateArgs = ["--history"]; text = "正在加载对话"
            default: stateArgs = []; text = "正在创建会话…"
            }
            app.launchArguments = stateArgs + (theme == "light" ? [] : ["--dark"])
                + (theme == "large" ? ["--compact", "--large", "--reduced-motion"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 10))
            if mode != "initial" { XCTAssertFalse(app.staticTexts["正在思考"].exists) }
            if mode != "sync" {
                XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", notice)).firstMatch.exists)
            }
            if mode == "failure" {
                XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "执行失败")).firstMatch.exists)
            }
            capture(app, name: "\(mode)-\(theme)")
            app.terminate()
        }
    }

    func testInitialProjectionWaitKeepsCreationProgressVisible() { review("initial") }
    func testEmptyHistoryShowsLoadingUntilSyncDeadline() {
        review("history")
        let app = XCUIApplication()
        app.launchArguments = ["--history", "--stalled"]
        app.launch()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", notice)).firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["正在思考"].exists)
        app.terminate()
    }
    func testStalledProjectionThemes() { review("sync") }
    func testStartupFailureThemes() { review("failure") }
    func testReadRecoveryKeepsTechnicalNoticesHidden() {
        let app = XCUIApplication()
        for (flags, expected) in [(["--repair", "--stalled"], "正在加载对话…"),
                                  (["--checking"], "正在加载对话…"),
                                  (["--partial"], "正在加载对话…"),
                                  (["--checking", "--stalled"], notice),
                                  (["--historical"], "暂无消息")] {
            app.launchArguments = flags + ["--history"]
            app.launch()
            XCTAssertTrue(app.staticTexts[expected].waitForExistence(timeout: 10))
            XCTAssertFalse(app.staticTexts["暂时无法加载消息"].exists)
            XCTAssertFalse(app.buttons["重新加载"].exists)
            XCTAssertFalse(app.staticTexts["正在思考"].exists)
            if expected != notice { XCTAssertFalse(app.staticTexts[notice].exists) }
            app.terminate()
        }
    }

    func testCompletedReplySurvivesRateLimitAndPrecedesReadFailure() {
        let app = XCUIApplication()
        for flag in ["--refresh-limited", "--refresh-failed"] {
            app.launchArguments = ["--history", "--dark", flag]
            app.launch()
            let replyFooter = app.buttons["conversation.assistant.more"]
            XCTAssertTrue(replyFooter.waitForExistence(timeout: 10))
            XCTAssertTrue(app.textViews["最终报告已整理完成。"].exists)
            let reload = app.buttons["重新加载"]
            if flag == "--refresh-limited" {
                XCTAssertFalse(app.staticTexts["请求过于频繁，请稍后重试。"].exists)
                XCTAssertFalse(reload.exists)
            } else {
                let error = app.staticTexts["读取失败，请重试"]
                XCTAssertTrue(error.exists)
                XCTAssertTrue(reload.isHittable)
                XCTAssertGreaterThan(error.frame.minY, replyFooter.frame.maxY)
                XCTAssertGreaterThan(reload.frame.minX, error.frame.maxX)
                XCTAssertLessThanOrEqual(reload.frame.minX - error.frame.maxX, 4)
                XCTAssertEqual(reload.frame.midY, error.frame.midY, accuracy: 2)
                XCTAssertGreaterThanOrEqual(reload.frame.width, 44)
                XCTAssertGreaterThanOrEqual(reload.frame.height, 44)
            }
            capture(app, name: "completed" + flag)
            app.terminate()
        }
    }

    func testCachedContentSurvivesRepairPartialReadAndFailure() {
        let app = XCUIApplication()
        for flag in ["--repair", "--partial", "--read-error"] {
            app.launchArguments = ["--history", "--cached-user-message", flag]
            app.launch()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@",
                "帮我整理报告")).firstMatch.waitForExistence(timeout: 10))
            XCTAssertFalse(app.staticTexts["正在加载对话…"].exists)
            XCTAssertFalse(app.staticTexts["暂无消息"].exists)
            if flag == "--read-error" { XCTAssertTrue(app.buttons["重新加载"].exists) }
            if flag == "--repair" { XCTAssertFalse(app.staticTexts["正在思考"].exists) }
            app.terminate()
        }
    }

    func testHistoricalStatusCardsAcrossThemesAndTextSizes() {
        let app = XCUIApplication()
        for theme in ["light", "dark", "large"] {
            app.launchArguments = ["--catalog", "--compact", "--reduced-motion"]
                + (theme == "light" ? [] : ["--dark"])
                + (theme == "large" ? ["--large"] : [])
            app.launch()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "已完成")).firstMatch.waitForExistence(timeout: 10))
            capture(app, name: "status-cards-" + theme)
            app.swipeUp()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "状态待确认")).firstMatch.waitForExistence(timeout: 5))
            capture(app, name: "status-cards-" + theme + "-bottom")
            app.terminate()
        }
    }

    func testHistoricalDetailStatusAtLargestSizeInLandscape() {
        let app = XCUIApplication()
        app.launchArguments = ["--historical", "--large", "--dark", "--reduced-motion", "--landscape"]
        defer { app.terminate(); XCUIDevice.shared.orientation = .portrait }
        app.launch()
        rotateToLandscape(app)
        XCTAssertTrue(app.staticTexts["整理本周的项目进展"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["已完成"].exists, "Completed status no longer occupies the navigation header")
        capture(app, name: "historical-detail-landscape")
    }

    func testBodyStatusFallbacksReuseNoticeAcrossThemes() {
        let app = XCUIApplication()
        for (status, title, theme) in [
            ("cancelled", "本次任务已停止", [String]()),
            ("waiting_approval", "任务正在等待确认", ["--dark"]),
            ("waiting_local", "任务正在等待确认", ["--dark", "--large", "--compact", "--reduced-motion"]),
            ("future", "暂时无法确认任务状态", ["--large", "--compact", "--reduced-motion"])
        ] {
            app.launchArguments = ["--body-status=" + status] + theme
            app.launch()
            XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 10))
            XCTAssertEqual(app.staticTexts.matching(identifier: title).count, 1)
            for headerStatus in ["已停止", "待确认", "未知状态", "执行中", "已完成"] {
                XCTAssertFalse(app.staticTexts[headerStatus].exists)
            }
            let titleFrame = app.staticTexts[title].frame
            XCTAssertGreaterThan(titleFrame.height, 0)
            XCTAssertTrue(app.windows.firstMatch.frame.contains(titleFrame))
            capture(app, name: "body-status-" + status)
            app.terminate()
        }
    }

    func testConfirmationDetailsReplaceFallbackWithoutDuplicates() {
        let app = XCUIApplication()
        app.launchArguments = ["--body-status=waiting_approval", "--status-transition"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["任务正在等待确认"].waitForExistence(timeout: 10))
        app.buttons["接收确认详情"].tap()
        XCTAssertTrue(app.staticTexts["确认继续操作"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["任务正在等待确认"].exists)
        XCTAssertEqual(app.staticTexts.matching(identifier: "确认继续操作").count, 1)
        app.buttons["任务结束"].tap()
        XCTAssertFalse(app.staticTexts["确认继续操作"].exists)
        XCTAssertFalse(app.staticTexts["任务正在等待确认"].exists)
        XCTAssertEqual(app.descendants(matching: .any)["conversation.currentAgent"].value as? String, "已完成")
    }

    func testPendingReceiptDoesNotHideCurrentWaitingFallback() {
        let app = XCUIApplication()
        app.launchArguments = ["--body-status=waiting_approval", "--status-pending-receipt"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["任务正在等待确认"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts.matching(identifier: "任务正在等待确认").count, 1)
        XCTAssertEqual(app.descendants(matching: .any)["conversation.currentAgent"].value as? String, "等待确认")
    }

    func testVisibleErrorKeepsSeparateUnavailableControlFeedback() {
        let app = XCUIApplication()
        app.launchArguments = ["--body-status=failed", "--body-visible-error", "--status-control-unavailable"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["已有错误说明"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts.matching(identifier: "已有错误说明").count, 1)
        XCTAssertTrue(app.staticTexts["当前会话暂不可控制"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["尚未获取错误详情，请在电脑查看。"].exists)
    }

    func testLandscapeLargeText() {
        let app = XCUIApplication()
        app.launchArguments = ["--history", "--large", "--dark", "--reduced-motion", "--landscape"]
        defer { app.terminate(); XCUIDevice.shared.orientation = .portrait }
        app.launch()
        rotateToLandscape(app)
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "正在加载对话")).firstMatch.waitForExistence(timeout: 10))
        capture(app, name: "history-landscape")
    }
}
