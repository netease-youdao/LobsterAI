import SwiftUI
import XCTest

final class AppAppearanceStoreTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!

    override func setUp() {
        super.setUp()
        suiteName = "AppAppearanceStoreTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    func testFreshInstallDefaultsToSystemAndSystemFont() {
        let store = AppAppearanceStore(defaults: defaults)
        XCTAssertEqual(store.theme, .system)
        XCTAssertEqual(store.theme.interfaceStyle, .unspecified)
        XCTAssertTrue(store.followsSystemFont)
        XCTAssertEqual(store.contentSize(system: .accessibilityExtraLarge), .accessibilityExtraLarge)
    }

    func testThemeAndCustomFontSurviveReload() {
        let store = AppAppearanceStore(defaults: defaults)
        store.selectTheme(.dark)
        store.saveFont(followsSystem: false, step: 3)
        let reloaded = AppAppearanceStore(defaults: defaults)
        XCTAssertEqual(reloaded.theme, .dark)
        XCTAssertFalse(reloaded.followsSystemFont)
        XCTAssertEqual(reloaded.fontStep, 3)
        XCTAssertEqual(reloaded.contentSize(system: .small), .extraExtraLarge)
    }

    func testSystemThemeAndFontCanBeRestored() {
        let store = AppAppearanceStore(defaults: defaults)
        store.selectTheme(.system)
        store.saveFont(followsSystem: false, step: 4)
        store.saveFont(followsSystem: true, step: 4)
        let reloaded = AppAppearanceStore(defaults: defaults)
        XCTAssertEqual(reloaded.theme.interfaceStyle, .unspecified)
        XCTAssertEqual(reloaded.contentSize(system: .small), .small)
        XCTAssertEqual(reloaded.fontStep, 4)
    }

    func testInvalidSavedSettingsFallBackToValidValues() {
        defaults.set("unknown", forKey: AppAppearanceStore.themeKey)
        defaults.set(100, forKey: AppAppearanceStore.fontStepKey)
        let store = AppAppearanceStore(defaults: defaults)
        XCTAssertEqual(store.theme, .system)
        XCTAssertEqual(store.fontStep, 4)
        store.saveFont(followsSystem: false, step: -1)
        XCTAssertEqual(store.fontStep, 0)
        XCTAssertEqual(store.contentSize(system: .large), .medium)
    }
}
