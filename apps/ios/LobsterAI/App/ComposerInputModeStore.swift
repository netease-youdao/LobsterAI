import Combine
import Foundation

/// One installation-wide choice shared by new tasks and every conversation.
/// Recording, submission, and stop controls must not overwrite this preference.
final class ComposerInputModeStore: ObservableObject {
    enum Mode: String {
        case text, voice
    }

    static let shared = ComposerInputModeStore()
    static let storageKey = "app.composer.inputMode.v1"
    @Published private(set) var mode: Mode
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        mode = defaults.string(forKey: Self.storageKey).flatMap(Mode.init(rawValue:)) ?? .text
    }

    func select(_ mode: Mode) {
        guard self.mode != mode else { return }
        AppAnalytics.record(.settings, [.settingKey: "input_mode", .oldValue: self.mode.rawValue, .newValue: mode.rawValue])
        defaults.set(mode.rawValue, forKey: Self.storageKey)
        self.mode = mode
    }
}
