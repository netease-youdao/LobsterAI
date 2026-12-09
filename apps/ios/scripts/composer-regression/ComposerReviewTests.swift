import XCTest
import SwiftUI
import UIKit

final class EditorState: ObservableObject {
    @Published var text = "first line\nsecond line\nthird line"
    @Published var focused = false
    @Published var height: CGFloat = 44
    @Published var selection = NSRange(location: 0, length: 0)
    @Published var allowsFocus = true
    var beforeEditingTextChanges: (() -> Void)?
    var submissions = 0
}
struct EditorHost: View {
    @ObservedObject var state: EditorState
    var body: some View {
        HStack {
            if !state.focused { Color.clear.frame(width: 44) }
            ComposerTextEditor(text: Binding(get: { state.text }, set: { value in
                state.beforeEditingTextChanges?()
                state.text = value
            }), isFocused: $state.focused,
                measuredHeight: $state.height, selection: $state.selection,
                maximumHeight: 100, reservesResizeButton: state.focused && state.height >= 100,
                allowsFocus: state.allowsFocus, onEditingEnded: {},
                onSubmit: { state.submissions += 1 })
                .frame(height: state.focused ? state.height : 44)
            if !state.focused { Color.clear.frame(width: 88) }
        }.frame(width: 340)
    }
}
@MainActor final class ComposerReviewTests: XCTestCase {
    var window: UIWindow!
    var host: UIHostingController<EditorHost>!
    var model: EditorState!
    func drain() { RunLoop.main.run(until: Date().addingTimeInterval(0.15)) }
    func mount() -> ComposerUIKitTextView {
        model = EditorState()
        host = UIHostingController(rootView: EditorHost(state: model))
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 812))
        window.rootViewController = host
        window.makeKeyAndVisible()
        drain()
        return findEditor(host.view)!
    }
    func findEditor(_ view: UIView) -> ComposerUIKitTextView? {
        if let view = view as? ComposerUIKitTextView { return view }
        return view.subviews.lazy.compactMap { self.findEditor($0) }.first
    }
    func clean() { window.isHidden = true; window.rootViewController = nil; host = nil; window = nil; drain() }

    func testOldDraftRenderedDuringTypingPreservesTheInsertionPoint() {
        let view = mount()
        defer { clean() }
        model.text = ""
        model.focused = true
        drain()
        model.beforeEditingTextChanges = { [unowned self] in
            // Force a render while the binding still holds the text from before this edit.
            model.objectWillChange.send()
            drain()
        }
        view.insertText("请")
        drain()
        XCTAssertEqual(view.selectedRange, NSRange(location: 1, length: 0))
        view.insertText("只")
        drain()
        XCTAssertEqual(model.text, "请只")
        model.text = ""
        drain()
        XCTAssertEqual(view.text, "")
    }

    func testReplayOfPreviousRenderDoesNotOverwriteRapidKeystrokes() {
        let view = mount()
        defer { clean() }
        let coordinator = view.delegate as! ComposerTextEditor.Coordinator
        model.text = ""
        model.focused = true
        drain()
        XCTAssertFalse(coordinator.needsTextUpdate(model: "", editor: "12"))
        for digit in "12345678" { view.insertText(String(digit)) }
        drain()
        XCTAssertEqual(view.text, "12345678")
        XCTAssertEqual(model.text, "12345678")
        model.text = ""
        drain()
        XCTAssertEqual(view.text, "")
        view.insertText("重新输入")
        drain()
        XCTAssertEqual(model.text, "重新输入")
    }

    func testProgrammaticFocusRetainsViewAndSelectionThroughResize() {
        let view = mount(); defer { clean() }
        model.selection = NSRange(location: 2, length: 5)
        model.focused = true
        drain()
        XCTAssertTrue(view.isFirstResponder)
        XCTAssertTrue(findEditor(host.view) === view)
        XCTAssertEqual(view.selectedRange, NSRange(location: 2, length: 5))
        view.resignFirstResponder(); drain()
        XCTAssertFalse(model.focused)
        XCTAssertEqual(view.bounds.height, 44, accuracy: 0.5)
        XCTAssertTrue(findEditor(host.view) === view)
    }
    func testLongPressDefersLayoutUntilReleaseAndKeepsSelection() {
        let view = mount(); defer { clean() }
        let touch = UITouch(); let event = UIEvent()
        view.touchObserver.touchesBegan([touch], with: event)
        XCTAssertTrue(view.becomeFirstResponder())
        view.selectedRange = NSRange(location: 0, length: 5)
        drain()
        XCTAssertFalse(model.focused)
        XCTAssertEqual(view.bounds.height, 44, accuracy: 0.5)
        view.touchObserver.touchesEnded([touch], with: event)
        drain()
        XCTAssertTrue(model.focused)
        XCTAssertTrue(findEditor(host.view) === view)
        XCTAssertEqual(view.selectedRange, NSRange(location: 0, length: 5))
    }
    func testCancelledTouchPublishesFocus() {
        let view = mount(); defer { clean() }
        let touch = UITouch(); let event = UIEvent()
        view.touchObserver.touchesBegan([touch], with: event)
        _ = view.becomeFirstResponder()
        view.touchObserver.touchesCancelled([touch], with: event)
        drain()
        XCTAssertTrue(model.focused)
        XCTAssertFalse(view.touchObserver.hasActiveTouches)
    }
    func testDeferredCallbackDoesNotRefocusAfterResigning() {
        let view = mount(); defer { clean() }
        let touch = UITouch(); let event = UIEvent()
        view.touchObserver.touchesBegan([touch], with: event)
        _ = view.becomeFirstResponder()
        view.touchObserver.touchesEnded([touch], with: event)
        view.resignFirstResponder()
        drain()
        XCTAssertFalse(model.focused)
        XCTAssertFalse(view.isFirstResponder)
    }
    func testDisabledEditorRejectsDelayedFocusPublication() {
        let view = mount(); defer { clean() }
        let coordinator = view.delegate as! ComposerTextEditor.Coordinator
        _ = view.becomeFirstResponder(); drain()
        model.focused = false
        let old = coordinator.parent
        coordinator.parent = ComposerTextEditor(text: old.$text, isFocused: old.$isFocused,
            measuredHeight: old.$measuredHeight, selection: old.$selection,
            maximumHeight: old.maximumHeight, reservesResizeButton: old.reservesResizeButton,
            allowsFocus: false, onEditingEnded: {}, onSubmit: {})
        coordinator.publishFocus(view)
        XCTAssertFalse(model.focused)
    }
    func testDismantledEditorRejectsDelayedFocusPublication() {
        let view = mount(); defer { clean() }
        let coordinator = view.delegate as! ComposerTextEditor.Coordinator
        let touch = UITouch(); let event = UIEvent()
        view.touchObserver.touchesBegan([touch], with: event)
        _ = view.becomeFirstResponder()
        view.touchObserver.touchesEnded([touch], with: event)
        ComposerTextEditor.dismantleUIView(view, coordinator: coordinator)
        drain()
        XCTAssertFalse(model.focused)
    }
    func testLongDraftScrollsAndResetsWhenCollapsed() {
        let view = mount(); defer { clean() }
        model.text = Array(repeating: "long draft line", count: 30).joined(separator: "\n")
        model.focused = true; drain()
        XCTAssertTrue(view.isScrollEnabled)
        XCTAssertLessThanOrEqual(view.bounds.height, 100)
        view.setContentOffset(CGPoint(x: 0, y: 150), animated: false)
        view.resignFirstResponder(); drain()
        XCTAssertFalse(view.isScrollEnabled)
        XCTAssertEqual(view.contentOffset, .zero)
        XCTAssertEqual(view.bounds.height, 44, accuracy: 0.5)
    }
    func testMenuNewlineEditsWithoutSubmitting() {
        let view = mount(); defer { clean() }
        model.focused = true; drain()
        view.selectedRange = NSRange(location: 5, length: 0)
        view.insertComposerNewline(nil); drain()
        XCTAssertEqual(model.submissions, 0)
        XCTAssertTrue(model.text.hasPrefix("first\n line"))
        XCTAssertEqual(view.selectedRange.location, 6)
    }
    func testMarkedChineseTextSurvivesUnrelatedSwiftUIUpdate() {
        let view = mount(); defer { clean() }
        model.focused = true; drain()
        view.selectedRange = NSRange(location: 0, length: view.text.utf16.count)
        view.setMarkedText("zhong", selectedRange: NSRange(location: 5, length: 0))
        XCTAssertNotNil(view.markedTextRange)
        let composingText = view.text
        model.text = "external draft refresh"
        drain()
        XCTAssertNotNil(view.markedTextRange)
        XCTAssertEqual(view.text, composingText)
        view.unmarkText()
    }
    func testKeyboardReturnSubmitsButDoesNotInsertNewline() {
        let view = mount(); defer { clean() }
        model.focused = true; drain()
        let before = view.text
        let coordinator = view.delegate as! ComposerTextEditor.Coordinator
        XCTAssertFalse(coordinator.textView(view,
            shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "\n"))
        XCTAssertEqual(model.submissions, 1)
        XCTAssertEqual(view.text, before)
    }
    func testObserverWaitsForAllTouchesAndRecoversFromReset() {
        let observer = ComposerTouchObserver(target: nil, action: nil)
        let first = UITouch(); let second = UITouch(); let event = UIEvent()
        var completions = 0
        observer.onTouchesFinished = { completions += 1 }
        observer.touchesBegan([first, second], with: event)
        observer.touchesEnded([first], with: event)
        XCTAssertTrue(observer.hasActiveTouches)
        XCTAssertEqual(completions, 0)
        observer.reset()
        XCTAssertFalse(observer.hasActiveTouches)
        XCTAssertEqual(completions, 1)
    }
    func testObserverDoesNotCompeteWithNativeRecognizers() {
        let observer = ComposerTouchObserver(target: nil, action: nil)
        let native = UILongPressGestureRecognizer()
        XCTAssertFalse(observer.canPrevent(native))
        XCTAssertFalse(observer.canBePrevented(by: native))
    }

    func testDisallowingFocusBlocksBecomeFirstResponderAndClearsStaleRequest() {
        let view = mount(); defer { clean() }
        model.allowsFocus = false
        drain()
        XCTAssertFalse(view.canBecomeFirstResponder)
        XCTAssertFalse(view.becomeFirstResponder())
        XCTAssertFalse(view.isFirstResponder)

        model.allowsFocus = true
        drain()
        // Request focus, then disallow before the async request executes.
        model.focused = true
        model.allowsFocus = false
        drain()
        XCTAssertFalse(view.isFirstResponder)
        XCTAssertFalse(model.focused)

        // Re-enabling must not resurrect the stale focus request.
        model.allowsFocus = true
        drain()
        XCTAssertFalse(view.isFirstResponder)
        XCTAssertFalse(model.focused)
    }
}

final class ComposerKeyboardVisibilityTests: XCTestCase {
    func testDockedKeyboardAcrossPhoneHeights() {
        for height in [568.0, 667.0, 812.0, 932.0] {
            let window = CGRect(x: 0, y: 0, width: 375, height: height)
            XCTAssertTrue(ComposerKeyboardVisibility.obscuresBottom(
                keyboardFrame: CGRect(x: 0, y: height - 300, width: 375, height: 300), windowBounds: window))
            XCTAssertFalse(ComposerKeyboardVisibility.obscuresBottom(
                keyboardFrame: CGRect(x: 0, y: height, width: 375, height: 300), windowBounds: window))
        }
    }
    func testFloatingHardwareAndMissingKeyboardDoNotHideNotice() {
        let window = CGRect(x: 0, y: 0, width: 1024, height: 1366)
        for frame in [CGRect.null, .zero,
                      CGRect(x: 200, y: 600, width: 320, height: 250),
                      CGRect(x: 0, y: 1366, width: 1024, height: 0)] {
            XCTAssertFalse(ComposerKeyboardVisibility.obscuresBottom(keyboardFrame: frame, windowBounds: window))
        }
    }
}

@MainActor final class ComposerKeyboardSpacingTests: XCTestCase {
    func testDefaultNoticeTextIncludesReferenceDisclaimer() {
        XCTAssertEqual(ComposerGenerationNotice().text, "内容由 AI 生成，仅供参考")
    }

    @available(iOS 16.0, *)
    func testHiddenNoticeKeepsTwelvePointKeyboardGap() {
        let host = UIHostingController(rootView: VStack(spacing: 0) {
            Color.blue.frame(height: 44)
            ComposerGenerationNotice().content(obscuresBottom: true)
        })
        let proposal = CGSize(width: 320, height: 1000)
        XCTAssertEqual(host.sizeThatFits(in: proposal).height, 56, accuracy: 0.5)
    }

    @available(iOS 16.0, *)
    func testSuppressedNoticeWithoutKeyboardKeepsTwelvePointGap() {
        let host = UIHostingController(rootView: VStack(spacing: 0) {
            Color.blue.frame(height: 44)
            ComposerGenerationNotice(showsNotice: false).content(obscuresBottom: false)
        })
        let proposal = CGSize(width: 320, height: 1000)
        XCTAssertEqual(host.sizeThatFits(in: proposal).height, 56, accuracy: 0.5)
    }

    @available(iOS 16.0, *)
    func testEmptyNoticeTextKeepsTwelvePointGap() {
        let host = UIHostingController(rootView: VStack(spacing: 0) {
            Color.blue.frame(height: 44)
            ComposerGenerationNotice(text: "   ").content(obscuresBottom: false)
        })
        let proposal = CGSize(width: 320, height: 1000)
        XCTAssertEqual(host.sizeThatFits(in: proposal).height, 56, accuracy: 0.5)
    }
}

final class ComposerFocusLayoutTests: XCTestCase {
    func testBlurBeforeKeyboardHideKeepsLayoutUntilDismissalStarts() {
        var layout = ComposerFocusLayout()
        layout.focusChanged(true)
        layout.keyboardChanged(isDocked: true)
        layout.focusChanged(false)
        XCTAssertTrue(layout.isExpanded, "Do not move buttons before the keyboard transition")
        layout.keyboardChanged(isDocked: false)
        XCTAssertFalse(layout.isExpanded)
    }

    func testKeyboardHideBeforeBlurAlsoEndsCompact() {
        var layout = ComposerFocusLayout()
        layout.focusChanged(true)
        layout.keyboardChanged(isDocked: true)
        layout.keyboardChanged(isDocked: false)
        XCTAssertTrue(layout.isExpanded, "Keep a still-focused hardware/floating keyboard editor expanded")
        layout.focusChanged(false)
        XCTAssertFalse(layout.isExpanded)
    }

    func testHardwareKeyboardBlurDoesNotWaitForNotification() {
        var layout = ComposerFocusLayout()
        layout.focusChanged(true)
        XCTAssertTrue(layout.isExpanded)
        layout.focusChanged(false)
        XCTAssertFalse(layout.isExpanded)
    }

    func testKeyboardAppearanceDoesNotBypassLongPressFocusGate() {
        var layout = ComposerFocusLayout()
        layout.keyboardChanged(isDocked: true)
        XCTAssertFalse(layout.isExpanded)
        layout.focusChanged(true)
        XCTAssertTrue(layout.isExpanded)
    }

    func testRefocusDuringDismissalDoesNotLeaveLayoutCollapsed() {
        var layout = ComposerFocusLayout()
        layout.focusChanged(true)
        layout.keyboardChanged(isDocked: true)
        layout.focusChanged(false)
        layout.keyboardChanged(isDocked: false)
        layout.focusChanged(true)
        layout.keyboardChanged(isDocked: false) // duplicate willHide/frame event
        layout.keyboardChanged(isDocked: true)
        XCTAssertTrue(layout.isExpanded)
    }

    func testAnimationUsesNotificationDurationIncludingZero() {
        for duration in [0.0, 0.2, 0.37, 0.5] {
            let note = Notification(name: UIResponder.keyboardWillHideNotification,
                userInfo: [UIResponder.keyboardAnimationDurationUserInfoKey: duration])
            XCTAssertEqual(ComposerKeyboardAnimation.duration(from: note), duration)
        }
        XCTAssertEqual(ComposerKeyboardAnimation.duration(from:
            Notification(name: UIResponder.keyboardWillHideNotification)), 0.25)
    }
}
