import XCTest

final class AppLanguageTests: XCTestCase {
    func testSimplifiedChineseLocalesResolveToSimplifiedChinese() {
        for identifier in ["zh-Hans", "zh-CN", "zh-SG", "zh-Hans-CN"] {
            XCTAssertEqual(
                AppLanguage.resolve(preferredLanguages: [identifier]),
                .simplifiedChinese,
                identifier
            )
        }
    }

    func testUnsupportedAndTraditionalChineseLocalesFallBackToEnglish() {
        for identifier in ["en", "en-US", "fr-FR", "zh-Hant", "zh-TW", "zh-HK"] {
            XCTAssertEqual(
                AppLanguage.resolve(preferredLanguages: [identifier]),
                .english,
                identifier
            )
        }
        XCTAssertEqual(AppLanguage.resolve(preferredLanguages: []), .english)
    }
}
