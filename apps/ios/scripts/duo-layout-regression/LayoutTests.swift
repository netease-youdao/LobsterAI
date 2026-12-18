import XCTest
import SwiftUI
import UIKit

final class DuoLayoutTests: XCTestCase {
    func testOrdinaryDevicesNeverOptIntoColumnsOrExtraHeaderSpacing() {
        for width in stride(from: 320.0, through: 1600, by: 40) {
            XCTAssertFalse(LobsterDuoLayout.usesColumns(enabled: false, width: width, largeText: false))
            XCTAssertEqual(LobsterDuoLayout.headerInset(enabled: false, width: width, safeTop: 0), 0)
        }
    }

    func testLargeTextAndNarrowViewportsKeepOneColumn() {
        XCTAssertTrue(LobsterDuoLayout.usesColumns(enabled: true, width: 900, largeText: false))
        XCTAssertFalse(LobsterDuoLayout.usesColumns(enabled: true, width: 900, largeText: true))
        XCTAssertFalse(LobsterDuoLayout.usesColumns(enabled: true, width: 400, largeText: false))
        XCTAssertFalse(LobsterDuoLayout.usesColumns(enabled: true, width: 759, largeText: false))
        XCTAssertTrue(LobsterDuoLayout.usesColumns(enabled: true, width: 760, largeText: false))
        XCTAssertEqual(LobsterDuoLayout.headerInset(enabled: true, width: 900, safeTop: 44), 0)
    }

    func testFocusedPanelStaysInsideViewportAndOffBookFold() {
        let bounds = CGRect(x: 0, y: 0, width: 1000, height: 700)
        for foldX in [360.0, 480, 620] {
            let fold = CGRect(x: foldX, y: 0, width: 12, height: 700)
            let result = LobsterDuoLayout.focusedRegion(bounds: bounds, divisions: [fold])
            XCTAssertTrue(bounds.contains(result))
            XCTAssertFalse(result.intersects(fold))
            XCTAssertGreaterThanOrEqual(result.width, 280)
        }
    }

    func testTabletopPanelUsesUpperRegionAndInvalidFoldCannotCollapseUI() {
        let bounds = CGRect(x: 0, y: 0, width: 800, height: 1100)
        let fold = CGRect(x: 0, y: 540, width: 800, height: 12)
        let result = LobsterDuoLayout.focusedRegion(bounds: bounds, divisions: [fold])
        XCTAssertTrue(bounds.contains(result))
        XCTAssertFalse(result.intersects(fold))
        XCTAssertLessThan(result.maxY, fold.minY)
        XCTAssertEqual(LobsterDuoLayout.focusedRegion(bounds: bounds, divisions: []), bounds)
        XCTAssertEqual(LobsterDuoLayout.focusedRegion(bounds: bounds, divisions: [CGRect(x: 1200, y: 0, width: 10, height: 1100)]), bounds)
        XCTAssertEqual(LobsterDuoLayout.focusedRegion(bounds: bounds, divisions: [CGRect(x: 0, y: 40, width: 800, height: 10)]), bounds)
    }

    @MainActor func testActualColumnLayoutRetainsBothChildHeightsAndStackSpacing() {
        let columns = UIHostingController(rootView: LobsterAdaptiveColumns(split: true, spacing: 24) {
            Color.red.frame(height: 100)
            Color.blue.frame(height: 180)
        })
        let stacked = UIHostingController(rootView: LobsterAdaptiveColumns(split: false, spacing: 24) {
            Color.red.frame(height: 100)
            Color.blue.frame(height: 180)
        })
        XCTAssertEqual(columns.sizeThatFits(in: CGSize(width: 900, height: 2000)).height, 180, accuracy: 1)
        XCTAssertEqual(stacked.sizeThatFits(in: CGSize(width: 400, height: 2000)).height, 304, accuracy: 1)
    }
}
