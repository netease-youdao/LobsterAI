import XCTest

final class UsageUITests: XCTestCase {
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testSourceRowsInLightAndDark() {
        for dark in [false, true] {
            let app = XCUIApplication(); app.launchArguments = dark ? ["--dark"] : []; app.launch()
            XCTAssertTrue(app.staticTexts["用量详情"].waitForExistence(timeout: 5))
            for title in ["每日行业资讯", "汇总本周项目进展与后续计划", "整理客户沟通记录", "分析产品体验"] {
                XCTAssertTrue(app.staticTexts[title].isHittable)
            }
            for source in ["定时任务", "IM · 飞书", "IM · 企业微信"] {
                let subtitle = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", source)).firstMatch
                XCTAssertTrue(subtitle.isHittable)
                XCTAssertLessThan(subtitle.frame.maxX, app.frame.maxX)
            }
            capture(dark ? "usage-sources-dark" : "usage-sources-light")
            app.buttons["隐藏任务内容"].tap()
            XCTAssertFalse(app.staticTexts["每日行业资讯"].exists)
            XCTAssertTrue(app.buttons["显示任务内容"].exists)
            app.buttons["显示任务内容"].tap()
            let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "每日行业资讯")).firstMatch
            row.tap()
            let turn = app.staticTexts["整理今天的重要行业资讯，并总结主要变化"]
            XCTAssertTrue(turn.waitForExistence(timeout: 5))
            capture(dark ? "usage-expanded-dark" : "usage-expanded-light")
            row.tap()
            XCTAssertFalse(turn.isHittable)
            app.terminate()
        }
    }
    func testMaximumDynamicTypeBothThemes() {
        for dark in [false, true] {
            let app = XCUIApplication(); app.launchArguments = ["--large"] + (dark ? ["--dark"] : []); app.launch()
            XCTAssertTrue(app.staticTexts["每日行业资讯"].waitForExistence(timeout: 5))
            let heading = app.staticTexts["用量详情"]
            let toggle = app.buttons["隐藏任务内容"]
            XCTAssertFalse(heading.frame.intersects(toggle.frame))
            XCTAssertGreaterThanOrEqual(app.staticTexts["近 7 天"].frame.minY, heading.frame.maxY)
            XCTAssertTrue(app.staticTexts["定时任务"].exists)
            capture(dark ? "usage-large-dark-top" : "usage-large-light-top")
            let target = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "IM · 企业微信")).firstMatch
            for _ in 0..<8 {
                if target.isHittable && app.scrollViews.firstMatch.frame.insetBy(dx: 0, dy: 35).contains(target.frame) { break }
                app.swipeUp()
            }
            XCTAssertTrue(target.isHittable)
            XCTAssertTrue(app.scrollViews.firstMatch.frame.contains(target.frame))
            capture(dark ? "usage-large-dark-scrolled" : "usage-large-light-scrolled")
            app.terminate()
        }
    }
    func testLandscape() {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = XCUIApplication(); app.launchArguments = ["--wide"]; app.launch()
        XCTAssertTrue(app.staticTexts["每日行业资讯"].waitForExistence(timeout: 5))
        capture("usage-landscape")
    }
}
