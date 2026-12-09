import XCTest
final class SearchUITests: XCTestCase {
 func testEdgeBackCancelsWithoutOpeningRowThenReturns() {
  let app=XCUIApplication(); app.launch()
  defer { app.terminate() }
  let row=app.buttons["search.result.0"]
  XCTAssertTrue(row.waitForExistence(timeout:5))
  let y=row.frame.midY
  let start=app.coordinate(withNormalizedOffset:.zero).withOffset(CGVector(dx:8,dy:y))
  let short=app.coordinate(withNormalizedOffset:.zero).withOffset(CGVector(dx:45,dy:y))
  start.press(forDuration:0.05,thenDragTo:short,withVelocity:.slow,thenHoldForDuration:0.4)
  XCTAssertFalse(app.staticTexts["已退出搜索"].exists)
  XCTAssertFalse(app.buttons["返回搜索"].exists)
  XCTAssertTrue(row.isHittable)
  // A cancelled edge gesture must leave ordinary result selection intact.
  row.tap()
  XCTAssertTrue(app.buttons["返回搜索"].waitForExistence(timeout:5))
  app.buttons["返回搜索"].tap()
  XCTAssertTrue(row.waitForExistence(timeout:5))
  let end=app.coordinate(withNormalizedOffset:.zero).withOffset(CGVector(dx:app.frame.width * 0.7,dy:row.frame.midY))
  app.coordinate(withNormalizedOffset:.zero).withOffset(CGVector(dx:8,dy:row.frame.midY))
   .press(forDuration:0.05,thenDragTo:end,withVelocity:.slow,thenHoldForDuration:0)
  XCTAssertTrue(app.staticTexts["已退出搜索"].waitForExistence(timeout:5))
  XCTAssertFalse(app.buttons["返回搜索"].exists)
 }
 func testSearchOpensSummaryWithoutDetailCacheAndRetainsQuery() {
  let app=XCUIApplication(); app.launch()
  let input=app.textFields["search.input"]
  XCTAssertTrue(input.waitForExistence(timeout:5))
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  XCTAssertEqual(app.keyboards.count, 0, "Entering search must not open the keyboard")
  capture("recent")
  input.tap(); input.typeText("北京")
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  XCTAssertFalse(app.buttons["search.result.1"].exists)
  capture("results")
  app.buttons["search.result.0"].tap()
  app.buttons["返回搜索"].tap()
  XCTAssertEqual(input.value as? String,"北京")
  app.buttons["清空搜索内容"].tap(); input.typeText("nomatch")
  XCTAssertTrue(app.staticTexts["未找到相关任务"].waitForExistence(timeout:5))
  capture("empty")
  app.buttons["清空搜索内容"].tap(); input.typeText("error")
  XCTAssertTrue(app.buttons["重试"].waitForExistence(timeout:5))
  capture("error")
 }
 func testRemovedSummaryCannotOpen() {
  let app=XCUIApplication(); app.launchArguments=["--removed"]; app.launch()
  let row=app.buttons["search.result.0"]
  XCTAssertTrue(row.waitForExistence(timeout:5))
  row.tap()
  XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout:5))
  XCTAssertTrue(app.staticTexts["该任务已被删除或不再可用"].exists)
  app.alerts.buttons["确定"].tap()
  XCTAssertFalse(row.exists)
  XCTAssertFalse(app.buttons["返回搜索"].exists)
 }
 func testLeavingSearchCancelsPendingOpen() {
  let app=XCUIApplication(); app.launchArguments=["--slow-open"]; app.launch()
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  app.buttons["search.result.0"].tap()
  app.buttons["search.back"].tap()
  XCTAssertTrue(app.staticTexts["已退出搜索"].exists)
  let unexpected = expectation(for:NSPredicate(format:"exists == true"), evaluatedWith:app.buttons["返回搜索"])
  unexpected.isInverted = true
  wait(for:[unexpected],timeout:3)
 }
 func testSearchBrowsesBeyondThirtyResults() {
  let app=XCUIApplication(); app.launch()
  let input=app.textFields["search.input"]
  XCTAssertTrue(input.waitForExistence(timeout:5))
  input.tap(); input.typeText("整理")
  XCTAssertTrue(app.buttons["search.result.1"].waitForExistence(timeout:5))
  // Start above the keyboard; the scroll view accessibility frame may extend underneath it.
  app.coordinate(withNormalizedOffset: CGVector(dx:0.5,dy:0.48))
   .press(forDuration:0.05,thenDragTo:app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.25)))
  XCTAssertEqual(app.keyboards.count, 0)
  for _ in 0..<14 {
   if app.buttons["search.result.68"].exists && app.buttons["search.result.68"].isHittable { break }
   app.scrollViews.firstMatch.swipeUp()
  }
  XCTAssertTrue(app.buttons["search.result.68"].isHittable)
 }
 func testSearchMatchesRecentAgentName() {
  let app=XCUIApplication(); app.launch()
  let input=app.textFields["search.input"]
  XCTAssertTrue(input.waitForExistence(timeout:5))
  input.tap(); input.typeText("Agent")
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  XCTAssertTrue(app.buttons["search.result.1"].exists)
 }
 func testDarkAndLarge() {
  let app=XCUIApplication(); app.launchArguments=["--dark","--large"]; app.launch()
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  let input = app.textFields["search.input"]
  input.tap(); input.typeText("北京")
  XCTAssertTrue(app.buttons["search.result.0"].waitForExistence(timeout:5))
  capture("dark-large")
  XCUIDevice.shared.orientation = .landscapeLeft
  capture("landscape")
  XCUIDevice.shared.orientation = .portrait
 }
 func capture(_ name:String) { let a=XCTAttachment(screenshot:XCUIApplication().screenshot()); a.name=name; a.lifetime = .keepAlways; add(a) }
}
