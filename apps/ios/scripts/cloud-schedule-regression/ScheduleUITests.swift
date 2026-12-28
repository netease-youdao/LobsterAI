import XCTest

final class ScheduleUITests: XCTestCase {
    private let app = XCUIApplication()
    private var add: XCUIElement { app.buttons["schedule.add"] }
    private var submit: XCUIElement { app.buttons["schedule.submit"] }
    private var detailCopy: XCUIElement { app.buttons["schedule.detail.copy"] }
    private let dispatchHint = "到点后云端会安排执行，繁忙时可能排队。"

    private func capture(_ name: String) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        self.add(screenshot)
    }

    override func record(_ issue: XCTIssue) {
        capture("Failure")
        print(app.debugDescription)
        super.record(issue)
    }

    private func launch(_ scenario: String = "empty", chinese: Bool = false, seed: String? = nil) {
        continueAfterFailure = false
        app.launchArguments = [
            "--automation-keep-awake",
            "-AppleLanguages", chinese ? "(zh-Hans)" : "(en)",
            "-AppleLocale", chinese ? "zh_CN" : "en_US"
        ]
        app.launchEnvironment["CASE"] = scenario
        app.launchEnvironment["SCHEDULE_TEST_SEED"] = seed
        app.launch()
        if scenario == "conversation" {
            XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 15))
        } else if seed == nil {
            XCTAssertTrue(add.waitForExistence(timeout: 15))
        }
    }

    private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let ready = NSPredicate(format: "exists == true AND hittable == true AND enabled == true")
        let expect = XCTNSPredicateExpectation(predicate: ready, object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expect], timeout: 10), .completed, "Not tappable: \(element)", file: file, line: line)
        element.tap()
    }

    private func button(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        tap(app.buttons[label].firstMatch, file: file, line: line)
    }

    private func text(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(app.staticTexts[label].firstMatch.waitForExistence(timeout: 10), label, file: file, line: line)
    }

    func testBottomSheetCreationAndRepeat() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        launch("weekly-preview", chinese: true)
        tap(add)
        let manual = app.buttons["自定义创建"]
        XCTAssertTrue(manual.waitForExistence(timeout: 8))
        XCTAssertGreaterThan(manual.frame.midY, app.frame.midY)
        XCTAssertTrue(app.buttons["对话创建"].exists)
        capture("Creation menu")
        button("schedule.creation.cancel")
        text("让云端按时帮你做事")
        XCTAssertFalse(submit.exists)

        tap(add)
        tap(manual)
        XCTAssertTrue(app.buttons["schedule.nextTime"].waitForExistence(timeout: 8))
        capture("Schedule editor")
        let upcoming = app.buttons["schedule.upcoming"]
        XCTAssertTrue(upcoming.waitForExistence(timeout: 8))
        if !upcoming.isHittable { app.swipeUp() }
        tap(upcoming)
        tap(upcoming)
        button("schedule.model")
        text("选择模型")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
        button("schedule.repeat")
        button("schedule.frequency.weekly")
        let weekdays = app.buttons["schedule.weekdays"]
        XCTAssertTrue(weekdays.waitForExistence(timeout: 8))
        XCTAssertTrue(weekdays.isSelected)
        button("schedule.weekend")
        XCTAssertFalse(app.buttons["schedule.weekday.1"].isSelected)
        XCTAssertTrue(app.buttons["schedule.weekday.6"].isSelected)
        XCTAssertTrue(app.buttons["schedule.weekday.7"].isSelected)
        XCTAssertTrue(app.buttons["schedule.nextTime"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["schedule.nextTime"].label.contains("周六"))
        capture("Weekend preset")
        button("schedule.weekday.5")
        XCTAssertFalse(app.buttons["schedule.weekend"].isSelected)
        XCTAssertTrue(app.buttons["schedule.weekday.5"].isSelected)
        tap(weekdays)
        XCTAssertFalse(app.buttons["schedule.weekday.7"].isSelected)
        button("schedule.repeat")
        text("选择重复周期")
        capture("Repeat options")
        button("schedule.frequency.monthly")
        button("schedule.monthDay")
        button("schedule.day.31")
        let day = app.buttons["schedule.monthDay"]
        XCTAssertTrue(day.waitForExistence(timeout: 8))
        XCTAssertTrue(day.label.contains("31"))
    }

    func testBottomSheetTimeCancelAndConfirm() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        launch(chinese: true, seed: "每天八点三十分整理新闻")
        button("发送")
        button("schedule.chat.edit")
        let time = app.buttons["schedule.time"]
        let confirm = app.buttons["schedule.picker.confirm"]
        for commit in [false, true] {
            XCTAssertTrue(time.waitForExistence(timeout: 8))
            XCTAssertTrue(time.label.contains("08:30"))
            tap(commit ? app.buttons["schedule.nextTime"] : time)
            let minutes = app.pickerWheels.element(boundBy: 1)
            XCTAssertTrue(minutes.waitForExistence(timeout: 8))
            XCTAssertEqual(app.pickerWheels.count, 2)
            if !commit { capture("Time picker") }
            minutes.adjust(toPickerWheelValue: "31")
            XCTAssertGreaterThan(confirm.frame.midY, app.frame.midY)
            tap(commit ? confirm : app.buttons["schedule.picker.close"])
        }
        XCTAssertTrue(time.waitForExistence(timeout: 8))
        XCTAssertTrue(time.label.contains("08:31"))
    }

    func testBottomSheetValidityAndOneTimeDate() {
        launch()
        tap(add)
        button("Create manually")
        let validity = app.buttons["schedule.validity"]
        XCTAssertTrue(validity.waitForExistence(timeout: 8))
        if !validity.isHittable { app.swipeUp() }
        tap(validity)
        button("schedule.validity.custom")
        button("schedule.validity.start")
        // With en_US the day of the month is the middle wheel.
        let day = app.pickerWheels.element(boundBy: 1)
        XCTAssertTrue(day.waitForExistence(timeout: 8))
        capture("Active dates")
        day.adjust(toPickerWheelValue: "12")
        text("The end date must be on or after the start date.")
        XCTAssertFalse(app.buttons["schedule.picker.confirm"].isEnabled)
        button("schedule.validity.end")
        day.adjust(toPickerWheelValue: "14")
        button("schedule.picker.confirm")
        XCTAssertTrue(validity.waitForExistence(timeout: 8))
        XCTAssertTrue(validity.label.contains("14"))

        button("schedule.repeat")
        button("schedule.frequency.once")
        let date = app.buttons["schedule.date"]
        XCTAssertTrue(date.waitForExistence(timeout: 8))
        XCTAssertFalse(validity.exists)
        tap(date)
        XCTAssertTrue(day.waitForExistence(timeout: 8))
        day.adjust(toPickerWheelValue: "16")
        button("schedule.picker.confirm")
        XCTAssertTrue(date.waitForExistence(timeout: 8))
        XCTAssertTrue(date.label.contains("16"))
    }

    func testSidebarAndForegroundRestoreCreate() {
        launch()
        text("Let the cloud run tasks on a schedule")
        button("Open sidebar")
        button("Close test sidebar")
        XCUIDevice.shared.press(.home)
        app.activate()
        tap(add)
        button("Create manually")
        XCTAssertTrue(submit.waitForExistence(timeout: 8))
        XCTAssertFalse(submit.isEnabled)
        XCTAssertFalse(app.staticTexts["Time zone"].exists)
        XCTAssertFalse(app.buttons.containing(.staticText, identifier: "Time zone").firstMatch.exists)
    }

    func testManualCreatePauseResumeAndDelete() {
        launch()
        button("New schedule")
        button("Create manually")
        let title = app.textFields["schedule.name"]
        tap(title)
        title.typeText("Test report")
        let prompt = app.textViews["schedule.prompt"]
        tap(prompt)
        prompt.typeText("Summarize fixture data")
        tap(submit)
        text("Schedule details")
        button("Pause")
        button("Resume")
        button("Confirm resume")
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 10))
        button("More actions")
        button("Delete")
        tap(app.alerts.buttons["Delete"])
        text("Let the cloud run tasks on a schedule")
    }

    private func openScheduleDetails(_ scenario: String, title: String = "Weekly report") {
        launch(scenario, chinese: true)
        tap(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch)
        text("任务详情")
    }

    func testFinishedOneTimeScheduleCopiesToDraftWithoutReusingExecutionTime() {
        openScheduleDetails("finished", title: "One-time report")
        text("已结束")
        XCTAssertFalse(app.staticTexts[dispatchHint].exists)
        XCTAssertTrue(detailCopy.waitForExistence(timeout: 8))
        XCTAssertEqual(detailCopy.label, "复制为新任务")
        tap(detailCopy)
        text("新建定时任务")
        button("schedule.chat.custom")
        let chooseTime = app.buttons["schedule.chooseTime"]
        XCTAssertTrue(chooseTime.waitForExistence(timeout: 8))
        XCTAssertEqual(chooseTime.label, "请确认重复周期并选择执行时间。")
        tap(chooseTime)
        button("schedule.picker.close")
        XCTAssertEqual(app.textFields["schedule.name"].value as? String, "One-time report")
        XCTAssertEqual(app.textViews["schedule.prompt"].value as? String, "Collect fixture data")
        XCTAssertTrue(submit.waitForExistence(timeout: 8))
        XCTAssertEqual(submit.label, "创建并启用")
        XCTAssertFalse(submit.isEnabled)
        button("返回")
        text("已结束")
        XCTAssertTrue(detailCopy.waitForExistence(timeout: 8))
    }

    func testEnabledScheduleShowsDispatchHint() {
        openScheduleDetails("existing")
        text(dispatchHint)
        XCTAssertFalse(detailCopy.exists)
    }

    func testFinishedCopyExplainsLimitAndStaysDisabled() {
        openScheduleDetails("finished-limit", title: "One-time report")
        text("计划数量已达上限，请删除不再需要的计划。")
        XCTAssertTrue(detailCopy.waitForExistence(timeout: 8))
        XCTAssertFalse(detailCopy.isEnabled)
        button("更多操作")
        XCTAssertTrue(app.buttons["删除"].waitForExistence(timeout: 8))
    }

    func testFinishedCopyRequiresReviewBeforeOpeningDraft() {
        launch("finished-review", chinese: true)
        button("更多操作")
        button("复制为新任务")
        tap(app.alerts.buttons["取消"])
        XCTAssertFalse(submit.exists)
        tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'One-time report'")).firstMatch)
        text("需检查上次结果")
        tap(detailCopy)
        tap(app.alerts.buttons["复制为新任务"])
        text("新建定时任务")
        XCTAssertTrue(submit.waitForExistence(timeout: 8))
        XCTAssertFalse(submit.isEnabled)
    }

    func testPausedScheduleHidesDispatchHint() {
        openScheduleDetails("paused")
        text("已暂停")
        XCTAssertFalse(app.staticTexts[dispatchHint].exists)
        XCTAssertFalse(detailCopy.exists)
    }

    func testDialogExampleFillsEditorAndProtectsChanges() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        launch(chinese: true)
        tap(add)
        button("对话创建")
        let tag = app.buttons["schedule.dialog.tag"]
        let generate = app.buttons["发送"]
        let editor = app.textViews.firstMatch
        XCTAssertTrue(tag.waitForExistence(timeout: 8))
        XCTAssertLessThan(tag.frame.midX, app.frame.midX)
        XCTAssertLessThan(tag.frame.midY, editor.frame.minY)
        XCTAssertFalse(generate.isEnabled)
        text("输入执行时间和任务内容")
        XCTAssertTrue(app.buttons["每月 1 日 09:00，汇总上月国内航天发射动态"].exists)
        capture("Dialog dark")

        let first = "每天 08:30，整理三条 AI 新闻"
        let second = "每周五 17:00，推荐三部适合周末看的科幻电影"
        button(first)
        XCTAssertEqual(editor.value as? String, first)
        XCTAssertTrue(generate.isEnabled)
        XCTAssertFalse(submit.exists)
        capture("Dialog editing")
        editor.typeText(" AI")
        button(second)
        tap(app.alerts.buttons["取消"])
        XCTAssertEqual(editor.value as? String, first + " AI")
        button(second)
        tap(app.alerts.buttons["替换"])
        XCTAssertEqual(editor.value as? String, second)
        tap(generate)
        text("定时任务已创建。")
        XCTAssertFalse(submit.exists)
        capture("Created in conversation")
        button("schedule.chat.edit")
        let prompt = app.textViews["schedule.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 8))
        XCTAssertEqual(prompt.value as? String, "推荐三部适合周末看的科幻电影")
    }

    func testDialogLongSeedStaysReadableBeforeEditing() {
        let seed = "每天 08:30，" + String(repeating: "整理各行业的重要新闻，附上摘要和来源。", count: 14)
        launch(chinese: true, seed: seed)
        let expand = app.buttons["放大输入框"]
        XCTAssertTrue(expand.waitForExistence(timeout: 10))
        let editor = app.textViews.firstMatch
        XCTAssertEqual(editor.value as? String, seed)
        XCTAssertGreaterThan(editor.frame.height, 88)
        XCTAssertTrue(app.buttons["发送"].isHittable)
        capture("Dialog long text")
        tap(expand)
        button("缩小输入框")
        XCTAssertTrue(app.buttons["发送"].waitForExistence(timeout: 8))
        XCTAssertEqual(editor.value as? String, seed)
        XCTAssertTrue(app.buttons["发送"].isHittable)
        capture("Dialog long editing")
    }

    func testDialogCreatesAndPausesInPlace() {
        launch()
        tap(add)
        button("Describe a task")
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 8))
        capture("Dialog light")
        button("Every Friday at 17:00 suggest three sci-fi films for the weekend")
        button("Remove the schedule tag and go back")
        tap(app.alerts.buttons["Cancel"])
        button("Send")
        text("Schedule created.")
        XCTAssertFalse(submit.exists)
        text("Enabled")
        button("schedule.chat.toggle")
        text("Paused")
        button("schedule.chat.toggle")
        text("Enabled")
        button("schedule.chat.edit")
        let prompt = app.textViews["schedule.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        XCTAssertEqual(prompt.value as? String, "suggest three sci-fi films for the weekend")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Weekly'")).firstMatch.exists)
    }

    func testDialogAsksForTimeBeforeCreating() {
        launch("auto", chinese: true, seed: "每天帮我整理新闻")
        let time = app.buttons["schedule.chat.time.09:00"]
        XCTAssertTrue(time.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["schedule.chat.toggle"].exists)
        capture("Ask for time")
        tap(time)
        text("定时任务已创建。")
        XCTAssertTrue(app.buttons["schedule.chat.toggle"].exists)
        capture("Scheduled at nine")
    }

    func testDialogExternalActionRequiresConfirmation() {
        launch("auto", chinese: true, seed: "每天早上八点给客户发邮件")
        let confirm = app.buttons["schedule.chat.confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["schedule.chat.toggle"].exists)
        capture("Review external action")
        button("取消")
        text("已取消，本次没有创建任务。")
        XCTAssertFalse(confirm.exists)
    }

    func testMissingTimeAndNameErrorCanBeFixedFromFooter() {
        launch(chinese: true, seed: "每天 8 点和 18 点整理新闻")
        button("发送")
        button("schedule.chat.custom")
        let chooseTime = app.buttons["schedule.chooseTime"]
        XCTAssertTrue(chooseTime.waitForExistence(timeout: 8))
        XCTAssertFalse(submit.isEnabled)
        tap(chooseTime)
        button("schedule.picker.confirm")
        XCTAssertTrue(app.buttons["schedule.nextTime"].waitForExistence(timeout: 8))
        let name = app.textFields["schedule.name"]
        tap(name)
        name.typeText(String(repeating: "A", count: 61))
        let fix = app.buttons["schedule.fixField"]
        XCTAssertTrue(fix.waitForExistence(timeout: 8))
        XCTAssertFalse(submit.isEnabled)
        tap(fix)
        name.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertFalse(fix.exists)
        XCTAssertTrue(submit.isEnabled)
    }

    func testChineseMinutesInPrefilledDraft() {
        launch(chinese: true, seed: "每天八点三十分整理新闻")
        button("发送")
        text("定时任务已创建。")
        button("schedule.chat.edit")
        let prompt = app.textViews["schedule.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        XCTAssertEqual(prompt.value as? String, "整理新闻")
        let time = app.buttons.matching(NSPredicate(format: "label CONTAINS '08:30'")).firstMatch
        XCTAssertTrue(time.waitForExistence(timeout: 8))
        XCTAssertTrue(submit.exists)
    }

    func testReadOnlyExplainsDisabledCreate() {
        launch("readonly")
        text("Activation and edits are unavailable. You can still view, pause or delete existing schedules.")
        XCTAssertFalse(add.isEnabled)
    }

    func testLimitDisablesCreate() {
        launch("limit")
        text("Schedule limit reached. Delete an unused schedule first.")
        XCTAssertFalse(add.isEnabled)
    }

    func testRetryInitialLoad() {
        launch("retry")
        text("Offline. Status may be out of date.")
        XCTAssertFalse(add.isEnabled)
        button("Reconnect test service")
        button("Retry")
        text("Let the cloud run tasks on a schedule")
        tap(add)
        XCTAssertTrue(app.buttons["Create manually"].waitForExistence(timeout: 8))
    }

    func testCompletionNoticeNamesTheTaskAndOpensItsResult() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        launch("completed", chinese: true)
        let result = app.buttons["schedule.completed.result"]
        XCTAssertTrue(result.waitForExistence(timeout: 12))
        for label in ["Weekly report", "已完成", "查看结果"] { XCTAssertTrue(result.label.contains(label)) }
        capture("Completed schedule")
        tap(result)
        text("个人空间")
        text("First lines")
        XCTAssertFalse(result.exists)
        capture("Scheduled result detail")
    }

    func testCompletionNoticeDismissesWithoutOpeningTheTask() {
        launch("completed")
        button("schedule.completed.close")
        XCTAssertFalse(app.buttons["schedule.completed.result"].exists)
        XCTAssertTrue(add.isHittable)
    }

    func testListSwitchesKeepOtherRowsStillWhileWaitingAndAfterRefresh() {
        launch("switches")
        let other = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Other report'")).firstMatch
        let toggle = app.switches.matching(NSPredicate(format: "label CONTAINS 'Weekly report'")).firstMatch
        let progress = app.activityIndicators.firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        let y = other.frame.minY
        func checkPosition() {
            XCTAssertEqual(other.frame.minY, y, accuracy: 1)
            XCTAssertTrue(app.switches.matching(NSPredicate(format: "label CONTAINS 'Other report'")).firstMatch.isEnabled)
        }
        tap(toggle)
        XCTAssertTrue(progress.waitForExistence(timeout: 2))
        checkPosition()
        capture("Pause in place")
        XCTAssertTrue(app.buttons["Paused 1"].waitForExistence(timeout: 6))
        checkPosition()
        tap(toggle)
        XCTAssertTrue(progress.waitForExistence(timeout: 2))
        checkPosition()
        button("Confirm resume")
        XCTAssertTrue(progress.waitForExistence(timeout: 2))
        checkPosition()
        XCTAssertTrue(app.buttons["Enabled 2"].waitForExistence(timeout: 6))
        checkPosition()
    }

    func testRejectedResumeExplainsConfigurationAndOffersEdit() {
        launch("resume-failure", chinese: true)
        tap(app.switches.firstMatch)
        button("确认恢复")
        let edit = app.buttons["编辑任务"]
        XCTAssertTrue(edit.waitForExistence(timeout: 8))
        XCTAssertGreaterThan(edit.frame.midY, app.frame.midY)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '未能开启任务'")).firstMatch.exists)
        capture("Resume settings")
        tap(edit)
        text("编辑任务")
        tap(submit)
        XCTAssertTrue(app.buttons["已暂停 1"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["模型或价格已更新，请重新确认。"].exists)
        tap(app.switches.firstMatch)
        button("确认恢复")
        XCTAssertTrue(app.buttons["已启用 1"].waitForExistence(timeout: 8))
    }

    func testRejectedRunKeepsTheSavedModel() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        launch("run-failure", chinese: true)
        button("更多操作")
        let cancel = app.buttons["schedule.actions.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 8))
        XCTAssertGreaterThan(cancel.frame.midY, app.frame.midY)
        capture("Task actions")
        tap(cancel)
        button("更多操作")
        button("立即运行")
        tap(app.alerts.buttons["运行一次"])
        text("未能立即运行。云端无法确认任务的模型或工具配置。")
        XCTAssertFalse(app.staticTexts["请选择可用模型"].exists)
        button("更多操作")
        button("编辑任务")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Quick'")).firstMatch.waitForExistence(timeout: 8))
    }

    func testDamagedPreviewBlocksSaveUntilRetry() {
        launch("bad-preview")
        tap(add)
        button("Create manually")
        let prompt = app.textViews["schedule.prompt"]
        tap(prompt)
        prompt.typeText("Test instructions")
        let retry = app.buttons["Service unavailable. Try again shortly. · Retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        XCTAssertFalse(submit.isEnabled)
        tap(retry)
        tap(submit)
        text("Schedule details")
    }

    func testUnavailableDateOpensPickerInsteadOfRetryingSameRule() {
        launch("past-once", seed: "Today at 00:00 collect news")
        button("Send")
        button("schedule.chat.custom")
        button("No future run is available. Check the date, time zone and date range.")
        XCTAssertTrue(app.pickerWheels.firstMatch.waitForExistence(timeout: 8))
        XCTAssertEqual(app.pickerWheels.count, 3)
        button("schedule.picker.close")
        XCTAssertTrue(submit.waitForExistence(timeout: 8))
        XCTAssertFalse(submit.isEnabled)
    }

    func testEditStaysPausedAndFilterCanBeCleared() {
        launch("paused")
        button("Enabled 0")
        button("Show all")
        button("More actions")
        button("Edit schedule")
        text("This schedule will stay paused after saving.")
        XCTAssertTrue(app.buttons["schedule.model"].label.contains("Quick · 0.1×"))
        let title = app.textFields["schedule.name"]
        tap(title)
        title.typeText(" Updated")
        tap(submit)
        button("Paused 1")
        let edited = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Updated'")).firstMatch
        tap(edited)
        XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 10))
        text("Model · Quick · 0.1×")
        button("More actions")
        button("Delete")
        tap(app.alerts.buttons["Cancel"])
        XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 10))
    }

    func testRejectedOccurrenceExplainsFailureWithoutOpeningConversation() {
        launch("results")
        button("Results")
        text("The task’s model or tool settings are unavailable.")
        XCTAssertFalse(app.buttons["Open conversation"].exists)
        button("Weekly report")
        text("Schedule details")
    }

    func testExpandAndContinueReadingResult() {
        launch("answer")
        button("Results")
        text("First lines")
        button("Show more")
        text("Page one")
        button("Read more")
        text("Page one and page two.")
        XCTAssertFalse(app.buttons["Read more"].exists)
        button("Show less")
        text("First lines")
    }

    func testReadingPositionIsKeptUntilNewResultsAreRequested() {
        launch("reading")
        button("Results")
        text("Earlier result 1")
        app.swipeUp()
        app.swipeUp()
        button("Publish fixture")
        let jump = app.buttons["New results"]
        XCTAssertTrue(jump.waitForExistence(timeout: 8))
        XCTAssertGreaterThan(jump.frame.midY, app.frame.midY)
        XCTAssertFalse(app.staticTexts["Newest result"].exists)
        tap(jump)
        text("Newest result")
        XCTAssertTrue(app.staticTexts["Newest result"].isHittable)
        XCTAssertFalse(jump.exists)
    }

    func testEmptyResultsReturnToList() {
        launch()
        button("Results")
        text("Results will appear here after a task runs.")
        capture("Empty results")
        button("View tasks")
        text("Let the cloud run tasks on a schedule")
    }

    func testSlowFirstLoadWaitsForConfirmedEmptyState() {
        launch("slow-first")
        let loading = app.descendants(matching: .any).matching(identifier: "schedule.loading").firstMatch
        let empty = "Let the cloud run tasks on a schedule"
        XCTAssertTrue(loading.waitForExistence(timeout: 4))
        XCTAssertFalse(app.staticTexts[empty].exists)
        capture("Initial load")
        text(empty)
        XCTAssertFalse(loading.exists)
    }

    func testCachedTasksAndResultsSurviveSlowRefreshAndReentry() {
        checkCachedPages("cached", result: "First lines")
    }

    func testCachedEmptyResultsStayVisibleDuringRefresh() {
        checkCachedPages("cached-empty", result: "Results will appear here after a task runs.")
    }

    private func checkCachedPages(_ scenario: String, result: String) {
        launch(scenario)
        let loading = app.descendants(matching: .any).matching(identifier: "schedule.loading").firstMatch
        func checkContent(_ element: XCUIElement) {
            XCTAssertTrue(element.waitForExistence(timeout: 5))
            XCTAssertFalse(loading.exists)
        }

        // This action is offered only after both the list and its results prefetch have completed.
        button("Refresh test pages")
        text("Refreshing test tasks")
        text("Refreshing test results")
        let tasks = app.buttons["Enabled 1"]
        checkContent(tasks)
        button("Results")
        checkContent(app.staticTexts[result])
        button("Tasks")
        checkContent(tasks)

        button("Open sidebar")
        button("Close test sidebar")
        text("Refreshing test tasks")
        checkContent(tasks)
        button("Results")
        checkContent(app.staticTexts[result])
    }

    private func sendInConversation(_ request: String) throws {
        launch("conversation")
        // A rendered reply can also expose a text view. The composer is at the bottom.
        let editor = try XCTUnwrap(app.textViews.allElementsBoundByIndex.max { $0.frame.midY < $1.frame.midY })
        tap(editor)
        editor.typeText(request)
        button("Send")
        button("Allow and send")
    }

    private var agentCard: XCUIElement { app.descendants(matching: .any)["schedule.agent.card"].firstMatch }
    private var agentApplied: XCUIElement { app.descendants(matching: .any)["schedule.agent.applied"].firstMatch }
    private var agentTag: XCUIElement { app.buttons["composer.schedule.tag"] }
    private let example = "每天 08:30，整理三条 AI 新闻"

    private func fillTaggedExample() {
        launch("agent-tag", chinese: true)
        tap(add)
        button("对话创建")
        XCTAssertTrue(agentTag.waitForExistence(timeout: 8))
        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertLessThan(agentTag.frame.midX, app.frame.midX)
        XCTAssertLessThan(agentTag.frame.midY, editor.frame.minY)
        XCTAssertTrue(app.buttons["composer.voiceButton"].exists)
        XCTAssertTrue(app.buttons["home.cloudModel"].exists)
        XCTAssertFalse(app.windows.firstMatch.buttons["发送"].isEnabled)
        capture("Cloud composer with scheduled task tag")
        button("composer.schedule.example.0")
        XCTAssertEqual(editor.value as? String, example)
        XCTAssertTrue(app.windows.firstMatch.buttons["发送"].isEnabled)
        XCTAssertFalse(agentCard.exists)
        XCTAssertFalse(submit.exists)
    }

    func testConversationScheduleTagCanBeRemoved() {
        fillTaggedExample()
        tap(agentTag)
        button("添加附件")
        XCTAssertFalse(agentTag.exists)
        let schedule = app.buttons["composer.schedule"]
        XCTAssertTrue(schedule.waitForExistence(timeout: 5))
        for label in ["相机", "照片与视频", "文件"] {
            let row = app.buttons[label]
            XCTAssertTrue(row.exists, label)
            XCTAssertEqual(row.frame.minX, schedule.frame.minX, accuracy: 1)
            XCTAssertEqual(row.frame.width, schedule.frame.width, accuracy: 1)
            XCTAssertEqual(row.frame.height, schedule.frame.height, accuracy: 1)
        }
        capture("Attachment menu with scheduled tasks")
        tap(schedule)
        XCTAssertTrue(agentTag.waitForExistence(timeout: 5))
        XCTAssertEqual(app.textViews.firstMatch.value as? String, example)
        XCTAssertFalse(agentCard.exists)
    }

    func testConversationScheduleTagCreatesInCloud() {
        app.launchEnvironment["SCHEDULE_TEST_DARK"] = "1"
        fillTaggedExample()
        capture("Filled scheduled task example")
        tap(app.windows.firstMatch.buttons["发送"])
        button("允许并发送")
        XCTAssertTrue(agentCard.waitForExistence(timeout: 10))
        XCTAssertTrue(agentApplied.waitForExistence(timeout: 5))
        XCTAssertFalse(agentTag.exists)
        XCTAssertFalse(app.buttons["schedule.agent.confirm"].exists)
        let title = app.staticTexts["定时任务"].firstMatch
        let request = app.staticTexts[example].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertTrue(request.exists)
        // The hidden clock and its gap should take only about one caption line of width.
        let offset = title.frame.minX - request.frame.minX
        XCTAssertGreaterThan(offset, 0)
        XCTAssertLessThanOrEqual(offset, title.frame.height * 1.5)
        capture("Created from a tagged cloud request")
    }

    func testConversationCreatesScheduleInPlace() throws {
        try sendInConversation("Every day at 08:00 summarize AI news")
        XCTAssertTrue(agentCard.waitForExistence(timeout: 10))
        XCTAssertTrue(agentApplied.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["schedule.agent.confirm"].exists)
        XCTAssertTrue(app.buttons["Send"].exists)
        XCTAssertFalse(submit.exists)
        capture("Schedule in cloud conversation")
        button("schedule.agent.detail")
        text("Schedule details")
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 8))
        button("Back")
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Morning report'")).firstMatch.exists)
    }

    func testConversationReferencesLastExchangeAndReviewsRewrite() throws {
        try sendInConversation("Every day at 09:00 use this format")
        XCTAssertTrue(agentCard.waitForExistence(timeout: 10))
        text("Summarize news with sources")
        XCTAssertFalse(agentApplied.exists)
        let cancel = app.buttons["schedule.agent.cancel"]
        let confirm = app.buttons["schedule.agent.confirm"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertEqual(cancel.frame.width, confirm.frame.width, accuracy: 1)
        XCTAssertEqual(cancel.frame.height, confirm.frame.height, accuracy: 1)
        XCTAssertGreaterThanOrEqual(cancel.frame.height, 48)
        capture("Review schedule from context")
        button("schedule.agent.confirm")
        XCTAssertTrue(agentApplied.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["schedule.agent.confirm"].exists)
        XCTAssertTrue(app.buttons["Send"].exists)
    }

    func testSchedulePromptStaysReadableAfterConfirmation() throws {
        let prompt = (1...6).map { "Summarize news from source \($0)." }.joined(separator: "\n")
        app.launchEnvironment["SCHEDULE_TEST_REVIEW_PROMPT"] = prompt
        try sendInConversation("Every day at 09:00 use this format")
        let body = app.staticTexts.matching(NSPredicate(format: "label == %@", prompt)).firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 10))
        let reviewHeight = body.frame.height
        XCTAssertGreaterThan(reviewHeight, 80)
        capture("Full schedule prompt before confirmation")
        button("schedule.agent.confirm")
        XCTAssertTrue(agentApplied.waitForExistence(timeout: 5))
        XCTAssertTrue(body.exists)
        XCTAssertGreaterThanOrEqual(body.frame.height, reviewHeight - 1)
        capture("Full schedule prompt after confirmation")
    }

    func testRepeatedChatAssentKeepsReviewUntilCardTap() throws {
        try sendInConversation("Every day at 09:00 use this format")
        let confirm = app.buttons["schedule.agent.confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        for reply in ["Confirm.", "Confirm"] {
            let editor = try XCTUnwrap(app.textViews.allElementsBoundByIndex.max { $0.frame.midY < $1.frame.midY })
            tap(editor)
            editor.typeText(reply)
            button("Send")
            let cleared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == false"), object: app.buttons["Send"])
            XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 5), .completed)
            XCTAssertTrue(confirm.isEnabled)
            XCTAssertFalse(agentApplied.exists)
        }
        tap(confirm)
        XCTAssertTrue(agentApplied.waitForExistence(timeout: 5))
        XCTAssertFalse(confirm.exists)
    }

    func testConversationCancelsScheduleReview() throws {
        try sendInConversation("Every day at 09:00 use this format")
        XCTAssertTrue(agentCard.waitForExistence(timeout: 10))
        button("schedule.agent.cancel")
        XCTAssertTrue(app.descendants(matching: .any)["schedule.agent.cancelled"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(agentApplied.exists)
        XCTAssertFalse(app.buttons["schedule.agent.confirm"].exists)
        XCTAssertTrue(app.buttons["Send"].exists)
    }
}
