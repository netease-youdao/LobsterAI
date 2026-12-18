import UIKit

/// Presentation feedback only; callers own acceptance, cancellation and deduplication.
@MainActor
enum LobsterHaptics {
    static let preferenceKey = "lobster.haptics.enabled"

    static var isEnabled: Bool {
        UserDefaults.standard.object(forKey: preferenceKey) as? Bool ?? true
    }

    enum Event {
        case primaryAction
        case drawerSettled
        case selectionChanged
        case recordingStarted
        case copied
        case success
        case warning
    }

    private static let lightImpact = UIImpactFeedbackGenerator(style: .light)
    private static let mediumImpact = UIImpactFeedbackGenerator(style: .medium)
    private static let selection = UISelectionFeedbackGenerator()
    private static let notification = UINotificationFeedbackGenerator()

    static func prepare(_ event: Event) {
        guard isEnabled else { return }
        switch event {
        case .primaryAction, .drawerSettled, .copied: lightImpact.prepare()
        case .recordingStarted: mediumImpact.prepare()
        case .selectionChanged: selection.prepare()
        case .success, .warning: notification.prepare()
        }
    }

    static func play(_ event: Event) {
        guard isEnabled else { return }
        switch event {
        case .primaryAction, .drawerSettled, .copied: lightImpact.impactOccurred()
        case .recordingStarted: mediumImpact.impactOccurred()
        case .selectionChanged: selection.selectionChanged()
        case .success: notification.notificationOccurred(.success)
        case .warning: notification.notificationOccurred(.warning)
        }
    }
}
