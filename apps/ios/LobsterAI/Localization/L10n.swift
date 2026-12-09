import Foundation
import os.log

enum L10n {
    private static let lock = NSLock()
    private static var configuredLanguage: AppLanguage = .resolve(preferredLanguages: Locale.preferredLanguages)
    private static var bundles: [AppLanguage: Bundle] = [:]

    static var language: AppLanguage {
        lock.lock()
        defer { lock.unlock() }
        return configuredLanguage
    }

    static var locale: Locale { language.locale }

    static func configure(language: AppLanguage) {
        lock.lock()
        configuredLanguage = language
        lock.unlock()
    }

    static func text(_ key: String, _ arguments: CVarArg...) -> String {
        let language = self.language
        let value = localizedValue(for: key, language: language)
        guard !arguments.isEmpty else { return value }
        return String(format: value, locale: language.locale, arguments: arguments)
    }

    /// Transitional helper for existing user-facing source strings. New copy should use semantic keys.
    static func source(_ source: String, _ arguments: CVarArg...) -> String {
        let language = self.language
        let localized = bundle(for: language).localizedString(forKey: source, value: source, table: nil)
        guard !arguments.isEmpty else { return localized }
        return String(format: localized, locale: language.locale, arguments: arguments)
    }

    private static func localizedValue(for key: String, language: AppLanguage) -> String {
        let selected = bundle(for: language).localizedString(forKey: key, value: nil, table: nil)
        if selected != key { return selected }

        if language != .english {
            let fallback = bundle(for: .english).localizedString(forKey: key, value: nil, table: nil)
            if fallback != key { return fallback }
        }

        os_log("Missing localization key: %{public}@", type: .error, key)
        return key
    }

    private static func bundle(for language: AppLanguage) -> Bundle {
        lock.lock()
        defer { lock.unlock() }
        if let cached = bundles[language] { return cached }

        guard let path = Bundle.main.path(forResource: language.rawValue, ofType: "lproj"),
              let bundle = Bundle(path: path) else {
            return .main
        }
        bundles[language] = bundle
        return bundle
    }
}
