import XCTest

final class ScheduleUITests: XCTestCase {
    private let app = XCUIApplication()
    private var add: XCUIElement { app.buttons["schedule.add"] }
    private var submit: XCUIElement { app.buttons["schedule.submit"] }
    private var detailCopy: XCUIElement { app.buttons["schedule.detail.copy"] }
    private let dispatchHint = "到点后云端会安排执行，繁忙时可能排队。"

    override func record(_ issue: XCTIssue) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.lifetime = .keepAlways
        self.add(screenshot)
        print(app.debugDescription)
        super.record(issue)
    }

    private func launch(_ scenario: String = "empty", chinese: Bool = false, seed: String? = nil) {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", chinese ? "(zh-Hans)" : "(en)", "-AppleLocale", chinese ? "zh_CN" : "en_US"]
        app.launchEnvironment["CASE"] = scenario
        app.launchEnvironment["SCHEDULE_TEST_SEED"] = seed
        app.launch()
        if seed == nil { XCTAssertTrue(add.waitForExistence(timeout: 15)) }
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
        text("请确认重复周期并选择执行时间。")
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

    func testDialogCreatesReviewableDraft() {
        launch()
        tap(add)
        button("Describe a task")
        button("Every Friday at 17:00 suggest weekend activities")
        button("Generate draft")
        let prompt = app.textViews["schedule.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        XCTAssertEqual(prompt.value as? String, "suggest weekend activities")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Weekly'")).firstMatch.exists)
        button("Back")
        tap(app.alerts.buttons["Discard"])
        text("Let the cloud run tasks on a schedule")
    }

    func testChineseMinutesInPrefilledDraft() {
        launch(chinese: true, seed: "每天八点三十分整理新闻")
        button("生成草稿")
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

    func testRejectedRunKeepsTheSavedModel() {
        launch("run-failure", chinese: true)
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

    func testEditStaysPausedAndFilterCanBeCleared() {
        launch("paused")
        button("Enabled 0")
        button("Show all")
        button("More actions")
        button("Edit schedule")
        text("This schedule will stay paused after saving.")
        let title = app.textFields["schedule.name"]
        tap(title)
        title.typeText(" Updated")
        tap(submit)
        button("Paused 1")
        let edited = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Updated'")).firstMatch
        tap(edited)
        XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 10))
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

    func testEmptyResultsReturnToList() {
        launch()
        button("Results")
        text("No runs yet")
        button("Tasks")
        text("Let the cloud run tasks on a schedule")
    }
}
