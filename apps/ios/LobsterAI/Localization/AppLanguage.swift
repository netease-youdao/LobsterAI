import Foundation

enum AppLanguagePreference: String, CaseIterable, Identifiable {
    case system
    case simplifiedChinese = "zh-Hans"
    case english = "en"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system:
            return L10n.text("language.preference.system")
        case .simplifiedChinese:
            return L10n.text("language.preference.simplified_chinese")
        case .english:
            return "English"
        }
    }
}

enum AppLanguage: String, Equatable {
    case simplifiedChinese = "zh-Hans"
    case english = "en"

    var locale: Locale { Locale(identifier: rawValue) }

    static func resolve(preferredLanguages: [String]) -> AppLanguage {
        guard let identifier = preferredLanguages.first?.lowercased() else { return .english }
        if identifier.hasPrefix("zh-hans") || identifier.hasPrefix("zh-cn") || identifier.hasPrefix("zh-sg") {
            return .simplifiedChinese
        }
        return .english
    }
}
