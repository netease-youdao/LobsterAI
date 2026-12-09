import Foundation

/// Permission preparation may outlive a press. Only the still-current hold
/// may use its result; releasing, leaving the page or another hold invalidates it.
final class VoiceHoldPreparation {
    private var requestID: UUID?

    static func isAvailable(text: String, isFocused: Bool, isExpanded: Bool,
                            canStartVoiceInput: Bool, hasStopControl: Bool) -> Bool {
        text.isEmpty && !isFocused && !isExpanded && canStartVoiceInput && !hasStopControl
    }

    func begin(prepare: (@escaping (Bool) -> Void) -> Void, onReady: @escaping () -> Void) {
        let id = UUID()
        requestID = id
        prepare { [weak self] allowed in
            guard let self, self.requestID == id else { return }
            self.requestID = nil
            if allowed { onReady() }
        }
    }

    @discardableResult func cancel() -> Bool {
        let wasPending = requestID != nil
        requestID = nil
        return wasPending
    }
}

// Track the original contact explicitly; a second finger must not inherit a
// recording, and all terminal paths must release the recording presentation.
struct VoiceHoldTrackingState<Contact: Hashable> {
    enum BeginResult { case wait, cancel, ignore }
    private(set) var contacts: Set<Contact> = []
    private(set) var owner: Contact?
    private(set) var recognized = false
    private(set) var blocked = false

    mutating func began(_ contact: Contact) -> BeginResult {
        contacts.insert(contact)
        if contacts.count > 1 {
            invalidate()
            return .cancel
        }
        guard !blocked, owner == nil else { return .ignore }
        owner = contact
        return .wait
    }

    mutating func recognize(_ contact: Contact) -> Bool {
        guard owner == contact, !blocked, contacts.contains(contact) else { return false }
        recognized = true
        return true
    }

    mutating func ended(_ contact: Contact) -> Bool {
        let shouldFinish = owner == contact && recognized && !blocked
        contacts.remove(contact)
        if owner == contact { owner = nil; recognized = false }
        if contacts.isEmpty { blocked = false }
        return shouldFinish
    }

    mutating func invalidate() {
        owner = nil
        recognized = false
        blocked = !contacts.isEmpty
    }

    mutating func reset() { self = Self() }
}
