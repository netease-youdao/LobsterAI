import Combine
import Foundation
import XCTest

final class ComposerInputModeStoreTests: XCTestCase {
    func testDefaultAndInvalidPreferenceUseText() {
        withDefaults { defaults in
            XCTAssertEqual(ComposerInputModeStore(defaults: defaults).mode, .text)
            defaults.set("unknown", forKey: ComposerInputModeStore.storageKey)
            XCTAssertEqual(ComposerInputModeStore(defaults: defaults).mode, .text)
        }
    }

    func testLastSelectionSurvivesNewComposerAndRestart() {
        withDefaults { defaults in
            let store = ComposerInputModeStore(defaults: defaults)
            store.select(.voice)
            XCTAssertEqual(ComposerInputModeStore(defaults: defaults).mode, .voice)
            store.select(.text)
            XCTAssertEqual(ComposerInputModeStore(defaults: defaults).mode, .text)
        }
    }

    func testSharedSelectionPublishesToOtherComposers() {
        withDefaults { defaults in
            let store = ComposerInputModeStore(defaults: defaults)
            var observed: [ComposerInputModeStore.Mode] = []
            let observation = store.$mode.sink { observed.append($0) }
            store.select(.voice)
            store.select(.voice)
            store.select(.text)
            XCTAssertEqual(observed, [.text, .voice, .text])
            withExtendedLifetime(observation) {}
        }
    }

    private func withDefaults(_ test: (UserDefaults) -> Void) {
        let name = "ComposerInputModeStoreTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        test(defaults)
    }
}
