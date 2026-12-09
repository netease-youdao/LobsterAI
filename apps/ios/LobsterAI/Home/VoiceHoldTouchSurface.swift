import SwiftUI
import UIKit
import os.log

struct VoiceHoldTouchSurface: UIViewRepresentable {
    let minimumDuration: TimeInterval
    var excludedRects: [CGRect] = []
    let onBegan: () -> Void
    let onMoved: (CGPoint) -> Void
    let onEnded: (CGPoint) -> Void
    let onCancelled: (String) -> Void
    var onTap: (() -> Void)? = nil

    func makeUIView(context: Context) -> VoiceHoldTouchView {
        let view = VoiceHoldTouchView()
        updateUIView(view, context: context)
        return view
    }

    func updateUIView(_ view: VoiceHoldTouchView, context: Context) {
        view.excludedRects = excludedRects
        view.hold.minimumDuration = minimumDuration
        view.hold.onBegan = onBegan
        view.hold.onMoved = onMoved
        view.hold.onEnded = onEnded
        view.hold.onCancelled = onCancelled
        view.onTap = onTap
    }

    static func dismantleUIView(_ view: VoiceHoldTouchView, coordinator: ()) {
        view.hold.invalidateTouchSession(reason: "surface_dismantled")
    }
}

final class VoiceHoldTouchView: UIView {
    let hold: VoiceHoldGestureRecognizer
    var excludedRects: [CGRect] = []

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        super.point(inside: point, with: event) && !excludedRects.contains { $0.contains(point) }
    }
    private let tap = UITapGestureRecognizer()
    var onTap: (() -> Void)? {
        didSet {
            if tap.isEnabled != (onTap != nil) { tap.isEnabled = onTap != nil }
        }
    }
    private var inactiveObserver: NSObjectProtocol?

    init(frame: CGRect = .zero, hold: VoiceHoldGestureRecognizer = VoiceHoldGestureRecognizer()) {
        self.hold = hold
        super.init(frame: frame)
        backgroundColor = .clear
        isMultipleTouchEnabled = true
        isAccessibilityElement = false
        addGestureRecognizer(hold)
        tap.addTarget(self, action: #selector(handleTap))
        tap.require(toFail: hold)
        tap.isEnabled = false
        addGestureRecognizer(tap)
        inactiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.hold.invalidateTouchSession(reason: "app_inactive") }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    @objc private func handleTap() {
        guard tap.state == .ended else { return }
        onTap?()
    }

    deinit {
        if let observer = inactiveObserver { NotificationCenter.default.removeObserver(observer) }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { hold.invalidateTouchSession(reason: "surface_detached") }
    }
}

/// Own the touch sequence once the hold is recognized. A plain UIView timer
/// cannot participate in gesture arbitration: an ancestor's drag can otherwise
/// cancel its touches after recording has already started.
class VoiceHoldGestureRecognizer: UIGestureRecognizer {
    var minimumDuration: TimeInterval = 0.2
    var onBegan: (() -> Void)?
    var onMoved: ((CGPoint) -> Void)?
    var onEnded: ((CGPoint) -> Void)?
    var onCancelled: ((String) -> Void)?
    private var tracking = VoiceHoldTrackingState<ObjectIdentifier>()
    private var timer: Timer?
    private var initialPoint = CGPoint.zero
    private var latestPoint = CGPoint.zero
    private var didBegin = false

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        addTarget(self, action: #selector(gestureStateChanged))
    }

    convenience init() { self.init(target: nil, action: nil) }

    deinit { timer?.invalidate() }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible || state == .began || state == .changed else { return }
        for touch in touches {
            switch tracking.began(ObjectIdentifier(touch)) {
            case .wait:
                initialPoint = touch.location(in: nil)
                latestPoint = initialPoint
                let owner = ObjectIdentifier(touch)
                timer?.invalidate()
                let holdTimer = Timer(timeInterval: minimumDuration, repeats: false) { [weak self] _ in
                    guard let self, self.view?.window != nil,
                          UIApplication.shared.applicationState == .active,
                          self.state == .possible, self.tracking.recognize(owner) else { return }
                    self.timer = nil
                    self.state = .began
                }
                timer = holdTimer
                RunLoop.main.add(holdTimer, forMode: .common)
            case .cancel:
                invalidateTouchSession(reason: "multiple_contacts")
            case .ignore: break
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first(where: { ObjectIdentifier($0) == tracking.owner }) else { return }
        latestPoint = touch.location(in: nil)
        if tracking.recognized {
            state = .changed
        } else if hypot(latestPoint.x - initialPoint.x, latestPoint.y - initialPoint.y) > 24 {
            invalidateTouchSession(reason: "moved_before_hold")
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches {
            let isOwner = tracking.owner == ObjectIdentifier(touch)
            let shouldFinish = tracking.ended(ObjectIdentifier(touch))
            if isOwner { timer?.invalidate(); timer = nil }
            if shouldFinish {
                latestPoint = touch.location(in: nil)
                state = .ended
            }
        }
        if tracking.contacts.isEmpty, state == .possible {
            // The last contact has already been removed; explicitly fail the
            // unrecognized short tap so UIKit can release competing gestures.
            clearSession(reason: "released_before_hold")
            state = .failed
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        invalidateTouchSession(reason: "system_touch_cancelled")
    }

    override func reset() {
        // A competing recognizer can fail/cancel us without delivering a touch
        // callback. Release the recording on that path too, exactly once.
        clearSession(reason: "recognizer_reset")
        super.reset()
    }

    func invalidateTouchSession(reason: String) {
        let hadContacts = !tracking.contacts.isEmpty
        clearSession(reason: reason)
        if state == .began || state == .changed { state = .cancelled }
        else if state == .possible, hadContacts { state = .failed }
    }

    @objc func gestureStateChanged() {
        switch state {
        case .began:
            // Start capture only after UIKit accepts this recognizer, so a
            // competing gesture cannot start and immediately cancel recording.
            guard tracking.recognized, !didBegin else { return }
            didBegin = true
            onBegan?()
            if didBegin { onMoved?(latestPoint) }
        case .changed:
            if didBegin { onMoved?(latestPoint) }
        case .ended:
            guard didBegin else { return }
            didBegin = false
            onEnded?(latestPoint)
        case .cancelled, .failed:
            clearSession(reason: "gesture_cancelled")
        default: break
        }
    }

    private func clearSession(reason: String) {
        timer?.invalidate(); timer = nil
        let hadSession = !tracking.contacts.isEmpty || didBegin
        let recognized = tracking.recognized
        // Clear before callbacks: removal or state publication can re-enter.
        tracking.reset()
        didBegin = false
        guard hadSession else { return }
        os_log("Voice hold gesture cancelled; reason=%{public}@ recognized=%{public}@ state=%{public}ld",
               log: AppLog.renderer, type: .info, reason,
               recognized ? "true" : "false", state.rawValue)
        onCancelled?(reason)
    }
}
