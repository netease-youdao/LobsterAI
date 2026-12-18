import XCTest
import UIKit
final class ShareUITests: XCTestCase {
    func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    // Decorative checkmarks are intentionally hidden from VoiceOver. Measure
    // their rendered accent pixels rather than exposing extra accessibility nodes.
    func selectionMarkFrame(in row: XCUIElement) -> CGRect {
        let screen = XCUIScreen.main.screenshot()
        let image = screen.image.cgImage!
        let width = image.width, height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let context = CGContext(data: &pixels, width: width, height: height,
            bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let scale = CGFloat(width) / XCUIApplication().frame.width
        let bounds = row.frame
        var xs = [Int](), ys = [Int]()
        let left = max(0, Int(bounds.minX * scale))
        let right = min(width, Int((bounds.minX + 44) * scale))
        let top = max(0, Int(bounds.minY * scale))
        let bottom = min(height, Int(min(bounds.maxY, bounds.minY + 140) * scale))
        if right > left && bottom > top {
            for y in top..<bottom { for x in left..<right {
                let offset = (y * width + x) * 4
                let r = Int(pixels[offset]), g = Int(pixels[offset + 1]), b = Int(pixels[offset + 2])
                if b > 150 && b - r > 60 && b - g > 60 { xs.append(x); ys.append(y) }
            } }
        }
        guard let minX = xs.min(), let maxX = xs.max(), let minY = ys.min(), let maxY = ys.max() else {
            XCTFail("Selected checkbox not visible in row: \(bounds)"); return .zero
        }
        return CGRect(x: CGFloat(minX) / scale, y: CGFloat(minY) / scale,
            width: CGFloat(maxX - minX + 1) / scale, height: CGFloat(maxY - minY + 1) / scale)
    }

    func testGenerationErrorStaysInlineAndReturnsToRetry() {
        continueAfterFailure = false
        let app = XCUIApplication()
        for flags in [["generation-error"], ["generation-error", "dark", "large"]] {
            app.launchArguments = flags + ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
            app.launch()
            let generate = app.buttons["conversation.share.generate"]
            let error = app.staticTexts["conversation.share.error"]
            XCTAssertTrue(generate.waitForExistence(timeout: 10))
            generate.tap()
            XCTAssertTrue(error.waitForExistence(timeout: 10))
            XCTAssertEqual(error.label, "图片加载失败，请返回后重试。")
            XCTAssertTrue(app.staticTexts["正在生成长图"].exists)
            XCTAssertTrue(app.staticTexts["未完成"].exists)
            XCTAssertFalse(app.staticTexts["进行中"].exists)
            XCTAssertFalse(generate.isHittable)
            XCTAssertGreaterThan(error.frame.minY, app.staticTexts["生成长图"].frame.maxY)
            XCTAssertTrue(app.buttons["conversation.share.cancel_generation"].isHittable)
            capture("inline-error-" + (flags.contains("dark") ? "dark-large" : "light"))
            app.buttons[flags.contains("dark") ? "conversation.share.cancel_generation" : "conversation.share.back"].tap()
            XCTAssertTrue(generate.waitForExistence(timeout: 5))
            XCTAssertFalse(error.exists)
            XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 2 条")
            generate.tap()
            XCTAssertTrue(app.buttons["conversation.share.open_system"].waitForExistence(timeout: 45))
            app.buttons["conversation.share.back"].tap()
            XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 2 条")
            app.terminate()
        }
    }

    func testPreviewEdgeSwipeReturnsToSelection() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        let generate = app.buttons["conversation.share.generate"]
        let share = app.buttons["conversation.share.open_system"]
        XCTAssertTrue(generate.waitForExistence(timeout: 10))
        let selectedRow = app.buttons["conversation.share.message.answer"]
        let selectionY = selectedRow.frame.minY
        generate.tap()
        XCTAssertTrue(share.waitForExistence(timeout: 45))
        XCTAssertFalse(generate.isHittable)
        XCTAssertFalse(selectedRow.isHittable)

        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5))
        // A short, slow drag cancels the back gesture.
        edge.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.10, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(share.isHittable)
        let preview = app.descendants(matching: .any).matching(identifier: "conversation.share.preview").firstMatch
        preview.swipeUp()
        XCTAssertTrue(share.isHittable)
        preview.pinch(withScale: 1.5, velocity: 1)
        // Panning the zoomed image away from the edge must not navigate back.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(share.isHittable)
        // Hold midway so the simulator can capture the real selection underlay.
        print("SHARE_BACK_REVEAL_BEGIN")
        edge.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 5)
        print("SHARE_BACK_REVEAL_END")
        XCTAssertTrue(generate.isHittable)
        XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 2 条")
        XCTAssertEqual(selectedRow.frame.minY, selectionY, accuracy: 1)

        // Returning releases the old output and still permits another export.
        generate.tap()
        XCTAssertTrue(share.waitForExistence(timeout: 45))
        app.buttons["conversation.share.back"].tap()
        XCTAssertTrue(generate.waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 2 条")
    }
    func testSelectionPreviewZoomAndNativeShare() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        XCTAssertTrue(app.buttons["conversation.share.generate"].waitForExistence(timeout: 10))
        let title = app.staticTexts["conversation.share.title"]
        XCTAssertEqual(title.label, "已选 2 条")
        XCTAssertFalse(app.staticTexts["全选已加载消息"].exists)
        // Tap the message body, well away from its checkbox. Markdown taps also select.
        for id in ["question", "answer"] {
            let row = app.buttons["conversation.share.message." + id]
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            row.coordinate(withNormalizedOffset: CGVector(dx:0.7,dy:0.1)).tap()
            XCTAssertEqual(title.label, "已选 1 条")
            row.coordinate(withNormalizedOffset: CGVector(dx:0.7,dy:0.1)).tap()
            XCTAssertEqual(title.label, "已选 2 条")
        }
        let all = app.buttons["conversation.share.select_all"]
        all.tap(); XCTAssertEqual(title.label, "已选 3 条"); XCTAssertEqual(all.value as? String, "已选择")
        all.tap(); XCTAssertEqual(title.label, "已选 0 条"); XCTAssertEqual(all.value as? String, "未选择")
        XCTAssertFalse(app.buttons["conversation.share.generate"].isEnabled)
        for id in ["question", "answer"] {
            app.buttons["conversation.share.message." + id].coordinate(withNormalizedOffset: CGVector(dx:0.7,dy:0.1)).tap()
        }
        XCTAssertEqual(title.label, "已选 2 条")
        capture("01-selection")
        app.buttons["conversation.share.generate"].tap()
        if app.otherElements["conversation.share.preparation"].waitForExistence(timeout: 1) { capture("02-preparation") }
        XCTAssertTrue(app.buttons["conversation.share.open_system"].waitForExistence(timeout: 45))
        XCTAssertFalse(app.buttons["conversation.share.done"].exists)
        capture("03-preview")
        XCTAssertFalse(app.buttons["conversation.share.zoom"].exists)
        XCTAssertFalse(app.staticTexts["长图预览"].exists)
        XCTAssertFalse(app.staticTexts["可放大查看"].exists)
        let preview = app.descendants(matching:.any).matching(identifier:"conversation.share.preview").firstMatch
        preview.pinch(withScale:1.5,velocity:1)
        capture("04-zoomed-preview")
        app.buttons["conversation.share.open_system"].tap()
        sleep(2)
        print("SHARE_SYSTEM_TREE\n" + app.debugDescription)
        capture("05-system-share")
        // Dismiss without selecting a recipient; no messages are sent to other people.
        app.swipeDown()
    }
    func testDarkAndLargeTextSelection() {
        let app = XCUIApplication()
        for flags in [["dark"], ["large"]] {
            app.launchArguments = flags + ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
            app.launch()
            XCTAssertTrue(app.buttons["conversation.share.generate"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["conversation.share.generate"].isHittable)
            capture("selection-" + flags[0])
            app.terminate()
        }
    }
    func testMultilineQuestionAndLongReply() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["stress", "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        XCTAssertTrue(app.buttons["conversation.share.generate"].waitForExistence(timeout: 10))
        sleep(2)
        XCTAssertTrue(app.buttons["conversation.share.select_all"].isHittable)
        XCTAssertTrue(app.buttons["conversation.share.cancel"].isHittable)
        XCTAssertTrue(app.buttons["conversation.share.generate"].isHittable)
        XCTAssertGreaterThanOrEqual(app.staticTexts["conversation.share.title"].frame.minY, 44)
        XCTAssertLessThan(app.buttons["conversation.share.generate"].frame.maxY, app.frame.maxY)
        // A multi-line question keeps its mark beside the first line, not the
        // center of the whole bubble. Scroll back from the selected answer.
        app.scrollViews.firstMatch.swipeDown()
        let question = app.buttons["conversation.share.message.question"]
        let questionMark = selectionMarkFrame(in: question)
        XCTAssertGreaterThan(question.frame.height, 120)
        XCTAssertLessThan(questionMark.midY - question.frame.minY, 40)
        XCTAssertGreaterThan(questionMark.midY - question.frame.minY, 20)
        capture("multiline-question")
        app.scrollViews.firstMatch.swipeUp()
        sleep(1)
        XCTAssertTrue(app.buttons["conversation.share.select_all"].isHittable)
        XCTAssertTrue(app.buttons["conversation.share.generate"].isHittable)
        XCTAssertGreaterThanOrEqual(app.staticTexts["conversation.share.title"].frame.minY, 44)
        XCTAssertLessThan(app.buttons["conversation.share.generate"].frame.maxY, app.frame.maxY)
        capture("long-reply-selection")
        app.buttons["conversation.share.generate"].tap()
        XCTAssertTrue(app.buttons["conversation.share.open_system"].waitForExistence(timeout: 60))
        capture("long-reply-export")
    }

    func testFormulaAndHeadingFirstLineAlignment() {
        continueAfterFailure = false
        let app = XCUIApplication()
        for scenario in ["formula-first", "heading-first"] {
            app.launchArguments = [scenario, "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
            app.launch()
            XCTAssertTrue(app.buttons["conversation.share.generate"].waitForExistence(timeout: 10))
            sleep(2)
            let row = app.buttons["conversation.share.message.answer"]
            // WKWebView cold-start time differs by simulator/runtime. Wait for
            // rendered DOM content, not the clipped raw-Markdown placeholder.
            let renderedText = scenario == "heading-first" ? "首行标题" : "公式后面的解释。"
            XCTAssertTrue(row.staticTexts[renderedText].waitForExistence(timeout: 20))
            // DOM accessibility can appear before SwiftUI applies its measured
            // height/first-line callback. Require the final geometry, too.
            let geometryReady = NSPredicate { _, _ in
                let mark = self.selectionMarkFrame(in: row)
                if scenario == "heading-first" {
                    return abs(mark.midY - row.staticTexts["首行标题"].frame.midY) <= 2
                }
                let offset = mark.midY - row.frame.minY
                print("Formula geometry row=\(row.frame) mark=\(mark) offset=\(offset)")
                return offset > 40 && offset < 95
            }
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: geometryReady, object: nil)], timeout: 30), .completed)
            let mark = selectionMarkFrame(in: row)
            capture(scenario + "-geometry")
            if scenario == "heading-first" {
                let heading = row.staticTexts["首行标题"]
                XCTAssertTrue(heading.exists)
                XCTAssertEqual(mark.midY, heading.frame.midY, accuracy: 2)
            } else {
                // Display math has top margin and padding; body line-height
                // would leave the mark close to the top instead of the formula.
                XCTAssertGreaterThan(mark.midY - row.frame.minY, 40)
                XCTAssertLessThan(mark.midY - row.frame.minY, 95)
            }
            capture(scenario + "-aligned")
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.1)).tap()
            XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 1 条")
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.1)).tap()
            XCTAssertEqual(app.staticTexts["conversation.share.title"].label, "已选 2 条")
            app.terminate()
        }
    }
}
