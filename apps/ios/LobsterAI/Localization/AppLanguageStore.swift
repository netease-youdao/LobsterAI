import Combine
import Foundation
import os.log

final class AppLanguageStore: ObservableObject {
    static let shared = AppLanguageStore()
    static let preferenceKey = "app.language.preference.v1"

    @Published private(set) var preference: AppLanguagePreference
    @Published private(set) var resolvedLanguage: AppLanguage

    var locale: Locale { resolvedLanguage.locale }

    private let defaults: UserDefaults
    private let preferredLanguages: () -> [String]

    init(
        defaults: UserDefaults = .standard,
        preferredLanguages: @escaping () -> [String] = { Locale.preferredLanguages }
    ) {
        self.defaults = defaults
        self.preferredLanguages = preferredLanguages

        let storedValue = defaults.string(forKey: Self.preferenceKey)
        let storedPreference = storedValue.flatMap(AppLanguagePreference.init(rawValue:)) ?? .system
        preference = storedPreference
        resolvedLanguage = Self.resolve(storedPreference, preferredLanguages: preferredLanguages())
        L10n.configure(language: resolvedLanguage)

        if let invalidValue = storedValue, AppLanguagePreference(rawValue: invalidValue) == nil {
            defaults.removeObject(forKey: Self.preferenceKey)
            os_log("Invalid app language preference reset to system", log: AppLog.lifecycle, type: .error)
        }
    }

    func select(_ newPreference: AppLanguagePreference) {
        if preference != newPreference { AppAnalytics.record(.settings, [.settingKey: "language", .oldValue: preference.rawValue, .newValue: newPreference.rawValue]) }
        let previousPreference = preference
        let previousLanguage = resolvedLanguage
        let newLanguage = Self.resolve(newPreference, preferredLanguages: preferredLanguages())

        defaults.set(newPreference.rawValue, forKey: Self.preferenceKey)
        L10n.configure(language: newLanguage)
        preference = newPreference
        resolvedLanguage = newLanguage

        os_log(
            "App language changed; previous_preference=%{public}@ previous_language=%{public}@ preference=%{public}@ language=%{public}@",
            log: AppLog.lifecycle,
            type: .info,
            previousPreference.rawValue,
            previousLanguage.rawValue,
            newPreference.rawValue,
            newLanguage.rawValue
        )
    }

    func refreshSystemLanguageIfNeeded() {
        guard preference == .system else { return }
        let newLanguage = Self.resolve(.system, preferredLanguages: preferredLanguages())
        guard newLanguage != resolvedLanguage else { return }
        L10n.configure(language: newLanguage)
        resolvedLanguage = newLanguage
        os_log(
            "App language refreshed from system; language=%{public}@",
            log: AppLog.lifecycle,
            type: .info,
            newLanguage.rawValue
        )
    }

    private static func resolve(
        _ preference: AppLanguagePreference,
        preferredLanguages: [String]
    ) -> AppLanguage {
        switch preference {
        case .system:
            return AppLanguage.resolve(preferredLanguages: preferredLanguages)
        case .simplifiedChinese:
            return .simplifiedChinese
        case .english:
            return .english
        }
    }
}
