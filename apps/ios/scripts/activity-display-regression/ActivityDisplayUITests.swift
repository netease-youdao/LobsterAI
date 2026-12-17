import XCTest

final class ActivityDisplayUITests: XCTestCase {
    private let app = XCUIApplication()
    override func setUp() { continueAfterFailure = false }
    override func tearDown() { app.terminate(); XCUIDevice.shared.orientation = .portrait }

    private func launch(_ arguments: [String] = []) {
        app.launchArguments = arguments
        app.launch()
        XCTAssertTrue(app.buttons["执行过程"].waitForExistence(timeout: 5))
        app.buttons["执行过程"].tap()
    }
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    func testFileEditShowsChangesDuringExecutionAndAfterCompletion() {
        for theme in [[], ["--dark", "--large"]] {
            launch(["--file-edit"] + theme)
            XCTAssertTrue(app.staticTexts["+3 -3"].exists)

            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "正在修改 build.js")).firstMatch.tap()
            XCTAssertTrue(app.staticTexts["修改内容"].exists)
            XCTAssertTrue(app.staticTexts["const value = 1;"].exists)
            XCTAssertTrue(app.staticTexts["remove me"].exists)
            XCTAssertTrue(app.staticTexts["insert me"].exists)
            XCTAssertTrue(app.staticTexts["const value = 2;"].exists)
            capture("file-edit-running" + (theme.isEmpty ? "-light" : "-dark"))
            app.buttons["complete"].tap()
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "已修改 build.js")).firstMatch.exists)
            XCTAssertTrue(app.staticTexts["const value = 2;"].exists)
            XCTAssertTrue(app.staticTexts["Successfully replaced 1 block"].exists)
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "已修改 build.js")).firstMatch.tap()
            XCTAssertFalse(app.staticTexts["修改内容"].exists)
            XCTAssertTrue(app.staticTexts["+3 -3"].exists)
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "已修改 build.js")).firstMatch.tap()
            XCTAssertTrue(app.staticTexts["const value = 2;"].exists)
            app.terminate()
        }
    }

    func testWebFetchTitlesShowHostsAndPreserveFailureDetails() {
        for theme in [[], ["--dark", "--large"]] {
            launch(["--web-fetch"] + theme)
            for host in ["wttr.in", "wttr.is"] {
                let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "读取了网页 \(host)")).firstMatch
                XCTAssertTrue(row.exists)
                XCTAssertEqual(row.label, "读取了网页 \(host)")
                XCTAssertTrue((row.value as? String)?.contains("执行失败") == true)
            }
            XCTAssertTrue(app.buttons["正在读取网页 ipinfo.io"].exists)
            capture(theme.isEmpty ? "web-fetch-light" : "web-fetch-dark-large")
            let failed = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "读取了网页 wttr.in")).firstMatch
            failed.tap()
            XCTAssertTrue(app.staticTexts["Request failed"].exists)
            failed.tap()
            app.buttons["complete"].tap()
            XCTAssertTrue(app.buttons["读取了网页 ipinfo.io"].exists)
            app.buttons["读取了网页 ipinfo.io"].tap()
            XCTAssertTrue(app.staticTexts["Location loaded"].exists)
            app.terminate()
        }
    }

    func testWebFetchTitlesUseEnglishLocalization() {
        launch(["--web-fetch", "--english"])
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Read wttr.in")).firstMatch.exists)
        XCTAssertTrue(app.buttons["Reading ipinfo.io"].exists)
        app.buttons["complete"].tap()
        XCTAssertTrue(app.buttons["Read ipinfo.io"].exists)
    }

    func testDesktopDescriptiveLabelsInBothLanguages() {
        for english in [false, true] {
            launch(["--desktop-labels"] + (english ? ["--english", "--dark"] : []))
            let running = english
                ? ["Searching \"SwiftUI\"", "Searching \"LobsterAI\"", "Updating the task list", "Waiting for command output", "Viewing cover.png", "Waiting for subagents", "Generating image...", "Using excel read"]
                : ["正在搜索「SwiftUI」", "正在搜索「LobsterAI」", "正在更新任务清单", "正在等待命令输出", "正在查看图片 cover.png", "正在等待子 Agent 完成", "图片生成中...", "正在使用 excel read"]
            for title in running { XCTAssertTrue(app.buttons[title].exists, title) }
            capture(english ? "desktop-labels-running-en" : "desktop-labels-running-zh")
            app.buttons["complete"].tap()
            let done = english
                ? ["Searched \"SwiftUI\"", "Searched \"LobsterAI\"", "Updated progress 1/2", "Checked command output", "Viewed cover.png", "Waiting for subagents", "Generated an image", "Used excel read"]
                : ["搜索了「SwiftUI」", "搜索了「LobsterAI」", "更新了任务进度 1/2", "查看了命令输出", "查看了图片 cover.png", "等待子 Agent 完成", "生成了图片", "使用了 excel read"]
            for title in done { XCTAssertTrue(app.buttons[title].exists, title) }
            capture(english ? "desktop-labels-done-en" : "desktop-labels-done-zh")
            app.terminate()
        }
    }

    func testBasicStepLabelsMatchDesktopInBothLanguages() {
        for english in [false, true] {
            launch(["--desktop-labels", "--basic-labels"] + (english ? ["--english"] : []))
            let running = english
                ? ["Running a command", "Reading a file", "Writing a file", "Editing a file", "Editing app.swift", "Starting a subagent"]
                : ["正在运行命令", "正在读取文件", "正在写入文件", "正在修改文件", "正在修改 app.swift", "正在启动子 Agent"]
            for title in running { XCTAssertTrue(app.buttons[title].exists, title) }
            app.buttons["complete"].tap()
            let done = english
                ? ["Ran a command", "Read a file", "Wrote a file", "Edited a file", "Edited app.swift", "Started a subagent"]
                : ["运行了命令", "读取了文件", "已写入文件", "已修改文件", "已修改 app.swift", "启动了子 Agent"]
            for title in done { XCTAssertTrue(app.buttons[title].exists, title) }
            app.terminate()
        }
    }

    func testDesktopIconCategoriesAndEmptyContextNoticeRemainVisible() {
        launch(["--icon-types"])
        for label in ["检查命令执行结果", "读取了文件", "已修改文件", "使用了 grep", "使用了 web_search", "查看了图片", "启动了子 Agent", "更新了任务进度", "使用了 Cron", "使用了 unknown_tool"] {
            XCTAssertTrue(app.buttons[label].exists, label)
        }
        XCTAssertTrue(app.staticTexts["上下文已整理"].exists)
        capture("desktop-icon-categories")
        app.buttons["使用了 unknown_tool"].tap()
        XCTAssertTrue(app.staticTexts["工具参数"].exists, "Unrecognized tools keep their original details")
    }

    func testLongActivityLabelsStayWithinOneLineAndKeepDetailsAccessible() {
        for theme in [[], ["--dark", "--large"]] {
            app.launchArguments = ["--window-test", "--long-rows", "--completed-history"] + theme
            app.launch()
            let process = app.buttons["执行过程"]
            XCTAssertTrue(process.waitForExistence(timeout: 5))
            process.tap()
            let group = app.buttons["remote.activity.group"]
            XCTAssertTrue(group.label.contains("读取了 1 个文件"))
            XCTAssertTrue(group.label.contains("调用了 1 次工具"), "VoiceOver keeps the untruncated summary")
            let maxHeight: CGFloat = theme.isEmpty ? 45 : 60
            XCTAssertGreaterThanOrEqual(group.frame.height, 44)
            XCTAssertLessThanOrEqual(group.frame.height, maxHeight)
            capture(theme.isEmpty ? "long-summary-light" : "long-summary-dark-large")
            group.tap()
            let command = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "检查桌面与演示文稿")).firstMatch
            XCTAssertTrue(command.exists)
            XCTAssertGreaterThanOrEqual(command.frame.height, 44)
            XCTAssertLessThanOrEqual(command.frame.height, maxHeight)
            XCTAssertLessThanOrEqual(command.frame.maxX, group.frame.maxX + 1)
            capture(theme.isEmpty ? "long-steps-light" : "long-steps-dark-large")
            command.tap()
            XCTAssertTrue(app.staticTexts["full-command-details"].exists)
            command.tap()
            group.tap()
            XCTAssertFalse(command.exists)
            app.terminate()
        }
    }

    func testBlankTrailingAreaTogglesShortAndLongRowsOnWideLayout() {
        for orientation in [[], ["--landscape"]] {
            app.launchArguments = ["--window-test", "--long-rows", "--completed-history", "--wide"] + orientation
            app.launch()
            XCUIDevice.shared.orientation = orientation.isEmpty ? .portrait : .landscapeLeft
            let process = app.buttons["执行过程"]
            XCTAssertTrue(process.waitForExistence(timeout: 5))
            // iPad rotation briefly exposes scaled transition frames to accessibility.
            let layoutReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let window = self.app.frame
                let oriented = orientation.isEmpty ? window.height > window.width : window.width > window.height
                return oriented && process.frame.height >= 44
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [layoutReady], timeout: 5), .completed)
            process.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            let group = app.buttons["remote.activity.group"]
            XCTAssertTrue(group.exists)
            XCTAssertEqual(group.frame.minY, process.frame.maxY, accuracy: 1)
            // Use the content width: landscape safe areas and iPad windows are narrower than the screen.
            XCTAssertEqual(group.frame.width, app.scrollViews.firstMatch.frame.width, accuracy: 1)
            XCTAssertEqual(group.frame.width, process.frame.width, accuracy: 1)
            group.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            let short = app.buttons["使用了 unknown_tool"]
            XCTAssertTrue(short.exists)
            XCTAssertGreaterThan(short.frame.width, group.frame.width - 20)
            XCTAssertGreaterThanOrEqual(short.frame.height, 44)
            capture(orientation.isEmpty ? "single-line-wide-portrait" : "single-line-wide-landscape")
            short.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertTrue(app.staticTexts["工具参数"].exists)
            short.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertFalse(app.staticTexts["工具参数"].exists)
            let long = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "检查桌面与演示文稿")).firstMatch
            XCTAssertEqual(long.frame.minY, group.frame.maxY, accuracy: 1)
            long.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertTrue(app.staticTexts["full-command-details"].exists)
            long.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertFalse(app.staticTexts["full-command-details"].exists)
            group.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertFalse(short.exists)
            process.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            XCTAssertFalse(group.exists)
            app.terminate()
            XCUIDevice.shared.orientation = .portrait
        }
    }

    func testStreamingThinkingFitsPreviewAndAvoidsBlankGapWhenEmpty() {
        for theme in [[], ["--dark", "--large"]] {
            app.launchArguments = ["--window-test", "--stream-thinking"] + theme
            app.launch()
            let preview = app.staticTexts["remote.activity.thinkingPreview"]
            XCTAssertTrue(preview.waitForExistence(timeout: 5))
            let thinkingRow = app.buttons["深度思考"]
            let status = app.staticTexts["正在思考"].firstMatch
            let shortHeight = preview.frame.height
            let shortStatusY = status.frame.minY

            // Empty thinking text must hide the preview rather than leave a blank gap.
            app.buttons["update"].tap()
            XCTAssertFalse(preview.exists)
            let emptyStatusY = status.frame.minY
            XCTAssertLessThan(emptyStatusY, shortStatusY)
            XCTAssertLessThan(emptyStatusY - thinkingRow.frame.maxY, shortHeight,
                "Empty thinking state must not leave a blank preview gap above the live status")
            if theme.isEmpty { capture("thinking-empty-live") }

            // Multi-line thinking grows to at most two lines and stays steady across streaming tails.
            app.buttons["update"].tap()
            XCTAssertTrue(preview.waitForExistence(timeout: 3))
            let twoLineHeight = preview.frame.height
            let twoLineStatusY = status.frame.minY
            XCTAssertGreaterThan(twoLineHeight, shortHeight)
            XCTAssertGreaterThan(twoLineStatusY, shortStatusY)
            if theme.isEmpty { capture("thinking-two-line-live") }

            app.buttons["update"].tap()
            XCTAssertTrue(preview.exists)
            XCTAssertEqual(preview.frame.height, twoLineHeight, accuracy: 1)
            XCTAssertEqual(status.frame.minY, twoLineStatusY, accuracy: 1,
                "Subsequent two-line tails must keep the status position stable")

            // Signature + whitespace only must also collapse the preview slot.
            app.buttons["update"].tap()
            XCTAssertFalse(preview.exists)
            XCTAssertEqual(status.frame.minY, emptyStatusY, accuracy: 1)

            // Collapsed short paragraphs stay within the 1–2 line preview cap.
            app.buttons["update"].tap()
            XCTAssertTrue(preview.waitForExistence(timeout: 3))
            let paragraphStatusY = status.frame.minY
            if theme.contains("--large") {
                XCTAssertLessThanOrEqual(preview.frame.height, twoLineHeight + 1)
            } else {
                XCTAssertEqual(preview.frame.height, shortHeight, accuracy: 1)
                XCTAssertEqual(paragraphStatusY, shortStatusY, accuracy: 1)
            }

            thinkingRow.tap()
            XCTAssertFalse(preview.exists)
            thinkingRow.tap()
            XCTAssertTrue(preview.exists)
            XCTAssertEqual(status.frame.minY, paragraphStatusY, accuracy: 1)
            app.terminate()
        }
    }

    func testOldFailedAndCancelledStepsStayInEarlierHistoryWhileRunning() {
        for extra in [[], ["--cancelled"]] {
            app.launchArguments = ["--window-test", "--failed-history"] + extra
            app.launch()
            let earlier = app.buttons["remote.activity.earlier"]
            XCTAssertTrue(earlier.waitForExistence(timeout: 5))
            let failed = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "步骤 2")).firstMatch
            XCTAssertFalse(failed.exists)
            XCTAssertTrue(app.buttons["步骤 3"].exists)
            earlier.tap()
            XCTAssertTrue(failed.exists)
            XCTAssertLessThan(failed.frame.minY, app.buttons["步骤 3"].frame.minY)
            failed.tap()
            XCTAssertTrue(app.staticTexts["command-2"].exists)
            failed.tap()
            earlier.tap()
            XCTAssertFalse(failed.exists)
            app.terminate()
        }
    }

    func testCloudActivityUsesDesktopRowsAndFitsThinkingPreviewToText() {
        app.launchArguments = ["--window-test", "--cloud-activity", "--stream-thinking"]
        app.launch()
        let earlier = app.buttons["remote.activity.earlier"]
        XCTAssertTrue(earlier.waitForExistence(timeout: 8))
        XCTAssertEqual(earlier.frame.height, 44, accuracy: 1)
        XCTAssertEqual(app.buttons["步骤 7"].frame.height, earlier.frame.height, accuracy: 1)
        XCTAssertEqual(app.buttons["深度思考"].frame.height, earlier.frame.height, accuracy: 1)
        capture("cloud-activity-steps")
        let preview = app.staticTexts["remote.activity.thinkingPreview"]
        XCTAssertTrue(preview.exists)
        let shortHeight = preview.frame.height
        app.buttons["update"].tap()
        XCTAssertFalse(preview.exists)
        app.buttons["update"].tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(preview.frame.height, shortHeight)
        earlier.tap()
        XCTAssertTrue(app.scrollViews["cloud.activity.earlierSteps"].exists)
        XCTAssertTrue(app.buttons["步骤 1"].isHittable)
        app.buttons["complete"].tap()
        XCTAssertFalse(earlier.exists)
        XCTAssertTrue(app.staticTexts["任务已完成"].exists)
    }

    func testRecentWindowAndCompletionUseOneDisclosureWithoutTiming() {
        app.launchArguments = ["--window-test"]
        app.launch()
        let earlier = app.buttons["remote.activity.earlier"]
        XCTAssertTrue(earlier.waitForExistence(timeout: 5))
        XCTAssertTrue(earlier.label.contains("2"))
        XCTAssertFalse(app.buttons["步骤 1"].exists)
        XCTAssertTrue(app.buttons["步骤 3"].exists)
        XCTAssertTrue(app.staticTexts["remote.activity.thinkingPreview"].exists)
        XCTAssertTrue(app.staticTexts["正在思考"].exists)
        capture("window-live-light")
        app.buttons["步骤 3"].tap()
        XCTAssertTrue(app.staticTexts["command-3"].exists)
        app.buttons["update"].tap()
        XCTAssertTrue(app.staticTexts["command-3"].exists, "An expanded step must remain visible when the recent window advances")
        XCTAssertTrue(earlier.label.contains("2"))
        earlier.tap()
        XCTAssertTrue(app.buttons["步骤 1"].exists)
        XCTAssertTrue(app.staticTexts["command-3"].exists)
        earlier.tap()
        app.buttons["complete"].tap()
        XCTAssertTrue(app.staticTexts["任务已完成"].exists)
        XCTAssertFalse(app.buttons["步骤 5"].exists)
        XCTAssertFalse(app.staticTexts["正在思考"].exists)
        app.buttons["执行过程"].tap()
        XCTAssertFalse(app.buttons["步骤 1"].exists)
        let summary = app.buttons["remote.activity.group"]
        XCTAssertTrue(summary.exists, "The desktop activity summary must remain inside the process")
        summary.tap()
        XCTAssertTrue(app.buttons["步骤 1"].exists)
        capture("window-completed-expanded")
    }

    func testCompletedHistoryWithFailedStepStillHasCollapsibleProcess() {
        for extra in [[], ["--cancelled"]] {
            app.launchArguments = ["--window-test", "--completed-history", "--failed-history"] + extra
            app.launch()
            let process = app.buttons["执行过程"]
            XCTAssertTrue(process.waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["步骤 1"].exists)
            XCTAssertFalse(app.buttons["步骤 3"].exists)
            let problem = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "步骤 2"))
            XCTAssertEqual(problem.count, 0, "Historical tool failure belongs inside the process")
            XCTAssertTrue(app.staticTexts["任务已完成"].exists)
            capture("history-collapsed" + extra.joined())
            process.tap()
            XCTAssertFalse(app.buttons["步骤 1"].exists)
            XCTAssertEqual(problem.count, 0)
            app.buttons["remote.activity.group"].tap()
            XCTAssertTrue(app.buttons["步骤 1"].exists)
            XCTAssertTrue(app.buttons["步骤 3"].exists)
            XCTAssertEqual(problem.count, 1, "The failed step appears once in its original group")
            process.tap()
            XCTAssertFalse(app.buttons["步骤 1"].exists)
            XCTAssertEqual(problem.count, 0)
            app.terminate()
        }
    }

    func testCompletedActivityOnlyHistoryRendersSettledGroupDirectly() {
        app.launchArguments = ["--window-test", "--completed-history", "--file-only"]
        app.launch()
        let group = app.buttons["remote.activity.group"]
        XCTAssertTrue(group.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["执行过程"].exists)
        XCTAssertFalse(app.buttons["步骤 1"].exists)
        group.tap()
        XCTAssertTrue(app.buttons["步骤 1"].exists)
        group.tap()
        XCTAssertFalse(app.buttons["步骤 1"].exists)
    }

    func testShenyangWeatherProjectionMatchesDesktopHierarchy() {
        for theme in [[], ["--dark", "--large"]] {
            app.launchArguments = ["--window-test", "--weather", "--completed-history"] + theme
            app.launch()
            let process = app.buttons["执行过程"]
            let group = app.buttons["remote.activity.group"]
            let command = app.buttons["查询沈阳过去一周天气数据"]
            XCTAssertTrue(process.waitForExistence(timeout: 5))
            XCTAssertFalse(group.exists)
            XCTAssertFalse(command.exists)
            XCTAssertTrue(app.staticTexts["沈阳最近一周天气：已整理每日天气。"].exists)
            process.tap()
            XCTAssertTrue(group.label.contains("运行了 1 个命令、调用了 1 次工具"))
            XCTAssertFalse(command.exists)
            XCTAssertGreaterThanOrEqual(group.frame.height, 44)
            capture(theme.isEmpty ? "weather-group-light" : "weather-group-dark-large")
            group.tap()
            XCTAssertTrue(command.exists)
            XCTAssertTrue(app.buttons["使用了 automations"].exists)
            let thoughts = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "深度思考"))
            XCTAssertEqual(thoughts.count, 2)
            XCTAssertLessThan(thoughts.element(boundBy: 0).frame.minY, command.frame.minY)
            XCTAssertLessThan(command.frame.minY, app.buttons["使用了 automations"].frame.minY)
            XCTAssertLessThan(app.buttons["使用了 automations"].frame.minY, thoughts.element(boundBy: 1).frame.minY)
            if theme.isEmpty {
                thoughts.element(boundBy: 0).tap()
                thoughts.element(boundBy: 1).tap()
                XCTAssertTrue(app.staticTexts["考虑沈阳的日期范围，再查询天气。"].exists)
                XCTAssertTrue(app.staticTexts["整理天气表格，然后给出出行建议。"].exists)
                capture("weather-details-light")
                command.tap()
                XCTAssertTrue(app.staticTexts["天气查询结果"].exists)
                command.tap()
            }
            group.tap()
            XCTAssertFalse(command.exists)
            process.tap()
            XCTAssertFalse(group.exists)
            XCTAssertTrue(app.staticTexts["沈阳最近一周天气：已整理每日天气。"].exists)
            app.terminate()
        }
    }

    func testWindowDarkLargeTextKeepsTouchTargetsAndPreviewBounded() {
        app.launchArguments = ["--window-test", "--dark", "--large"]
        app.launch()
        let earlier = app.buttons["remote.activity.earlier"]
        XCTAssertTrue(earlier.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(earlier.frame.height, 44)
        let step = app.buttons["步骤 3"]
        XCTAssertGreaterThanOrEqual(step.frame.height, 44)
        capture("window-dark-large")
        step.tap()
        XCTAssertTrue(app.staticTexts["command-3"].exists)
    }

    func testExpandUpdateAndCompleteKeepArgumentsAndOutputAccessible() {
        launch()
        let command = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "检查 python-pptx 是否可用")).firstMatch
        XCTAssertTrue(command.waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["python -c import_pptx"].exists)
        command.tap()
        XCTAssertTrue(app.staticTexts["python -c import_pptx"].exists)
        app.buttons["update"].tap()
        XCTAssertTrue(app.staticTexts["python -c import_pptx"].exists)
        app.buttons["complete"].tap()
        XCTAssertTrue(app.staticTexts["pptx available"].waitForExistence(timeout: 3))
        capture("expanded-completed")
        command.tap()
        XCTAssertFalse(app.staticTexts["python -c import_pptx"].exists)
        let thought = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "深度思考")).firstMatch
        XCTAssertTrue(thought.label.contains("分析测试内容"))
        XCTAssertFalse(app.staticTexts["第二行详细推理"].exists)
        thought.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第二行详细推理")).firstMatch.exists)
        thought.tap()
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第二行详细推理")).firstMatch.exists)
    }
    func testHistoryFailureAndCancellationRemainVisibleInDarkMode() {
        launch(["--dark"])
        XCTAssertTrue(app.buttons["读取了 SKILL.md"].exists)
        XCTAssertFalse(app.buttons["正在读取 SKILL.md"].exists)
        XCTAssertTrue((app.buttons["失败步骤"].value as? String)?.contains("执行失败") == true)
        XCTAssertTrue((app.buttons["取消步骤"].value as? String)?.contains("已取消") == true)
        XCTAssertFalse(app.staticTexts["执行失败"].exists)
        XCTAssertFalse(app.staticTexts["已取消"].exists)
        capture("dark-collapsed")
    }
    func testRemoteInputAndPairedOutputCanLoadAndRetry() {
        launch(["--remote"])
        let command = app.buttons["加载后的命令描述"]
        XCTAssertTrue(command.waitForExistence(timeout: 5))
        command.tap()
        XCTAssertTrue(app.staticTexts["remote command"].exists)
        let retry = app.buttons["重试加载结果"]
        XCTAssertTrue(retry.waitForExistence(timeout: 3))
        retry.tap()
        XCTAssertTrue(app.staticTexts["remote output"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["wrong output message"].exists)
        capture("remote-content")
    }
    func testLargeTextInLandscapeKeepsStepTappable() {
        launch(["--large", "--dark", "--landscape"])
        XCUIDevice.shared.orientation = .landscapeLeft
        let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            self.app.frame.width > self.app.frame.height
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [landscape], timeout: 5), .completed)
        let command = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "检查 python-pptx 是否可用")).firstMatch
        XCTAssertTrue(command.waitForExistence(timeout: 3))
        XCTAssertGreaterThanOrEqual(command.frame.height, 44)
        command.tap()
        XCTAssertTrue(app.staticTexts["python -c import_pptx"].exists)
        capture("large-text-landscape")
    }

    func testErrorDetailsKeepSummaryAndToggleInPlace() {
        for theme in [[], ["--dark"]] {
            app.launchArguments = ["--error-details"] + theme
            app.launch()
            let toggle = app.buttons["技术详情"]
            let title = app.staticTexts["模型响应超时，请稍后重试。"]
            let following = app.staticTexts["after-error"]
            let details = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "provider: lobsterai-server")).firstMatch
            XCTAssertTrue(toggle.waitForExistence(timeout: 5))
            let titleY = title.frame.minY
            let toggleY = toggle.frame.minY
            let collapsedFollowingY = following.frame.minY
            // Accessibility frames can round down by one physical pixel.
            XCTAssertGreaterThanOrEqual(toggle.frame.height, 43.5)
            for _ in 0..<3 {
                toggle.tap()
                XCTAssertTrue(details.exists)
                XCTAssertEqual(title.frame.minY, titleY, accuracy: 1)
                XCTAssertEqual(toggle.frame.minY, toggleY, accuracy: 1)
                XCTAssertGreaterThan(details.frame.minY, toggle.frame.maxY)
                XCTAssertGreaterThan(following.frame.minY, collapsedFollowingY)
                toggle.tap()
                XCTAssertFalse(details.exists)
                XCTAssertEqual(title.frame.minY, titleY, accuracy: 1)
                XCTAssertEqual(toggle.frame.minY, toggleY, accuracy: 1)
                XCTAssertEqual(following.frame.minY, collapsedFollowingY, accuracy: 1)
            }
            capture(theme.isEmpty ? "error-collapsed-light" : "error-collapsed-dark")
            toggle.tap()
            capture(theme.isEmpty ? "error-expanded-light" : "error-expanded-dark")
            app.terminate()
        }
    }

    func testTerminalTablePreservesRowsAndScrollsWithoutExtraControls() {
        app.launchArguments = ["--table-test"]
        app.launch()
        app.buttons["查看文件清单"].tap()
        let table = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Name ")).firstMatch
        XCTAssertTrue(table.waitForExistence(timeout: 3))
        let originalHeight = table.frame.height
        XCTAssertLessThan(originalHeight, 90, "Four terminal rows must not wrap on a 375-point viewport")
        XCTAssertFalse(app.staticTexts["左右滑动查看完整内容"].exists)
        XCTAssertFalse(app.buttons["自动换行"].exists)
        XCTAssertFalse(app.buttons["保留格式"].exists)
        let viewport = app.scrollViews.matching(identifier: "remote.tool.preformatted").element(boundBy: 1)
        XCTAssertLessThanOrEqual(viewport.frame.width, 343)
        let originalX = table.frame.minX
        viewport.swipeLeft()
        XCTAssertLessThan(table.frame.minX, originalX - 50)
        capture("table-scrolled")
        XCTAssertEqual(table.frame.height, originalHeight, accuracy: 1)
        app.buttons["update"].tap()
        XCTAssertTrue(table.label.contains("new-file"))
        XCTAssertLessThan(table.frame.height, 110)
        capture("table-preserved")
    }

    func testTerminalTableSupportsDarkLargeTextAndLandscape() {
        app.launchArguments = ["--table-test", "--dark", "--large", "--landscape"]
        app.launch()
        XCUIDevice.shared.orientation = .landscapeLeft
        app.buttons["查看文件清单"].tap()
        let table = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Name ")).firstMatch
        XCTAssertTrue(table.waitForExistence(timeout: 3))
        XCTAssertLessThan(table.frame.height, 220)
        let viewport = app.scrollViews.matching(identifier: "remote.tool.preformatted").element(boundBy: 1)
        XCTAssertLessThan(viewport.frame.width, app.frame.width)
        let list = app.collectionViews.firstMatch
        let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9))
        let end = list.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.15))
        start.press(forDuration: 0.05, thenDragTo: end)
        capture("table-dark-large-before-horizontal-scroll")
        viewport.swipeLeft()
        capture("table-dark-large-landscape")
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertFalse(app.staticTexts["左右滑动查看完整内容"].exists)
        XCTAssertFalse(app.buttons["自动换行"].exists)
        XCTAssertFalse(app.buttons["保留格式"].exists)
    }

    func testOfflineStopsThinkingWithoutEndingRunAndReconnectRestoresIt() {
        for theme in [[], ["--dark", "--large"]] {
            app.launchArguments = ["--offline-test"] + theme
            app.launch()
            let thinking = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "思考中")).firstMatch
            XCTAssertTrue(thinking.waitForExistence(timeout: 5), app.debugDescription)
            app.buttons["presence-toggle"].tap()
            XCTAssertTrue(app.staticTexts["电脑离线"].waitForExistence(timeout: 3))
            XCTAssertFalse(thinking.exists)
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "深度思考")).firstMatch.exists)
            XCTAssertEqual(app.staticTexts["actual-run-status"].label, "running")
            capture(theme.isEmpty ? "offline-light" : "offline-dark-large")
            app.buttons["presence-toggle"].tap()
            XCTAssertTrue(thinking.waitForExistence(timeout: 3))
            XCTAssertFalse(app.staticTexts["电脑离线"].exists)
            XCTAssertEqual(app.staticTexts["actual-run-status"].label, "running")
            app.terminate()
        }
    }
}
