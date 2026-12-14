import XCTest
import SwiftUI
import UIKit

private final class ComposerSpeech: SpeechTranscriptionServicing {
    var permission: ((Result<Void, SpeechTranscriptionError>) -> Void)?
    var synchronousPermissionResult: Result<Void, SpeechTranscriptionError>?
    var result: ((Result<String, SpeechTranscriptionError>) -> Void)?
    var partial: ((String) -> Void)?
    var level: ((CGFloat) -> Void)?
    var starts = 0
    var finishes = 0
    var cancellations = 0
    func prepare(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void) {
        if let syncResult = synchronousPermissionResult {
            completion(syncResult)
            return
        }
        permission = completion
    }
    func start(partialResult: @escaping (String) -> Void,
               completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void) throws {
        try start(partialResult: partialResult, audioLevel: { _ in }, completion: completion)
    }
    func start(partialResult: @escaping (String) -> Void,
               audioLevel: @escaping (CGFloat) -> Void,
               completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void) throws {
        starts += 1
        partial = partialResult
        level = audioLevel
        result = completion
    }
    func finish() { finishes += 1 }
    func cancel() { cancellations += 1 }
}

private final class ComposerModel: ObservableObject {
    @Published var draft = ""
    @Published var isPageActive = true
    @Published var stop = false
    @Published var canSend = true
    @Published var canStartVoiceInput = true
    @Published var attachments = [HomeAttachment]()
    var skillOptions: [CloudCatalog.Skill] = []
    @Published var selectedSkills: [CloudCatalog.Skill] = []
    @Published var viewportHeight: CGFloat = 780
    var submissions = [(String, Bool)]()
    var acceptsSubmission = false
    var clearsDraftOnSubmission = true
    var persistedDrafts = [String]()
    weak var composerSizeProbe: UIView?
}

private struct ComposerSizeProbe: UIViewRepresentable {
    let model: ComposerModel
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        model.composerSizeProbe = view
        return view
    }
    func updateUIView(_ view: UIView, context: Context) {}
}

private struct ComposerHost: View {
    @ObservedObject var model: ComposerModel
    let controller: VoiceInputController
    var body: some View {
        TaskComposer(draft: $model.draft, placeholder: "分配一个任务或提问任何问题", voiceInput: controller,
            attachments: $model.attachments, canSend: model.canSend,
            canStartVoiceInput: model.canStartVoiceInput,
            onEditingEnded: { model.persistedDrafts.append(model.draft) },
            toggleAttachmentMenu: {}, submitRemoteTask: { text, hasAttachments, _ in
                // Real pages recheck current send eligibility at submission time.
                guard model.canSend else { return false }
                model.submissions.append((text, hasAttachments))
                if model.acceptsSubmission && model.clearsDraftOnSubmission { model.draft = "" }
                return model.acceptsSubmission
            }, stopControl: model.stop ? TaskComposerStopControl(isEnabled: true, isStopping: false, action: {}) : nil,
            skillSelection: model.skillOptions.isEmpty ? nil : ComposerSkillSelection(
                options: model.skillOptions, selected: $model.selectedSkills, editable: true))
        .environment(\.composerViewportHeight, model.viewportHeight)
        .background(ComposerSizeProbe(model: model))
        .disabled(!model.isPageActive)
    }
}

private struct RecommendationComposerHost: View {
    @ObservedObject var model: HomeViewModel
    @ObservedObject var composer: ComposerModel
    var body: some View {
        TaskComposer(draft: $model.draft, placeholder: "分配一个任务或提问任何问题", voiceInput: model.voiceInput,
            attachments: $composer.attachments, canSend: composer.canSend, canStartVoiceInput: true,
            onEditingEnded: {}, toggleAttachmentMenu: {},
            submitRemoteTask: { text, hasAttachments, _ in
                composer.submissions.append((text, hasAttachments))
                if composer.acceptsSubmission { model.draft = "" }
                return composer.acceptsSubmission
            }, stopControl: nil)
    }
}

@MainActor final class TaskComposerIntegrationTests: XCTestCase {
    private var window: UIWindow!
    private var model: ComposerModel!
    private var speech: ComposerSpeech!
    private var controller: VoiceInputController!
    private var previousMode: ComposerInputModeStore.Mode!
    private func drain() { RunLoop.main.run(until: Date().addingTimeInterval(0.12)) }

    override func setUp() {
        super.setUp()
        previousMode = ComposerInputModeStore.shared.mode
        ComposerInputModeStore.shared.select(.text)
        model = ComposerModel()
        speech = ComposerSpeech()
        speech.synchronousPermissionResult = .success(())
        controller = VoiceInputController(service: speech)
        let host = UIHostingController(rootView: ComposerHost(model: model, controller: controller))
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 812))
        window.rootViewController = host
        window.makeKeyAndVisible()
        drain()
    }

    override func tearDown() {
        controller.cancel()
        window.isHidden = true
        window.rootViewController = nil
        drain()
        ComposerInputModeStore.shared.select(previousMode)
        super.tearDown()
    }

    private func find<T: UIView>(_ type: T.Type, in view: UIView? = nil) -> T? {
        let view = view ?? window.rootViewController!.view!
        if let result = view as? T { return result }
        return view.subviews.lazy.compactMap { self.find(type, in: $0) }.first
    }

    private func findProbe(_ identifier: String, in view: UIView? = nil) -> ComposerTestActionProbeView? {
        let root = view ?? window.rootViewController!.view!
        if let probe = root as? ComposerTestActionProbeView, probe.accessibilityIdentifier == identifier {
            return probe
        }
        return root.subviews.lazy.compactMap { self.findProbe(identifier, in: $0) }.first
    }

    @discardableResult
    private func tapButton(_ identifier: String, file: StaticString = #filePath, line: UInt = #line) -> Bool {
        guard let probe = findProbe(identifier) else {
            XCTFail("Missing button with identifier \(identifier)", file: file, line: line)
            return false
        }
        guard probe.isActionEnabled else {
            return false
        }
        probe.action?()
        drain()
        return true
    }

    private func startVoiceTap(file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(tapButton("composer.voiceButton", file: file, line: line), file: file, line: line)
        XCTAssertEqual(controller.state, .recording, file: file, line: line)
    }

    private func finishVoiceTap(file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(tapButton("composer.voiceFinishButton", file: file, line: line), file: file, line: line)
    }

    private func cancelVoiceTap(file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(tapButton("composer.voiceCancelButton", file: file, line: line), file: file, line: line)
    }

    private func composePinyin() -> ComposerUIKitTextView {
        let editor = find(ComposerUIKitTextView.self)!
        editor.becomeFirstResponder()
        drain()
        editor.setMarkedText("buhaokan", selectedRange: NSRange(location: 8, length: 0))
        editor.delegate?.textViewDidChange?(editor)
        drain()
        XCTAssertNotNil(editor.markedTextRange)
        XCTAssertEqual(model.draft, "buhaokan")
        return editor
    }

    // MARK: - ChatGPT-style tap-to-record voice dictation

    func testSingleTapOnVoiceButtonStartsRecordingImmediatelyWithoutHoldToTalkMode() throws {
        XCTAssertNotNil(find(ComposerUIKitTextView.self))
        XCTAssertNil(find(VoiceHoldTouchView.self))

        startVoiceTap()
        XCTAssertEqual(speech.starts, 1)
        XCTAssertNotNil(findProbe("composer.voiceCancelButton"))
        XCTAssertNotNil(findProbe("composer.voiceFinishButton"))
        XCTAssertNil(find(ComposerUIKitTextView.self), "Empty draft collapses cleanly into inline dictation bar")

        finishVoiceTap()
        XCTAssertEqual(controller.state, .finalizing)
        XCTAssertEqual(speech.finishes, 1)
        XCTAssertEqual(findProbe("composer.voiceFinishButton")?.isActionEnabled, false)
        XCTAssertEqual(findProbe("composer.voiceCancelButton")?.isActionEnabled, true)

        speech.result?(.success("帮我总结一下今天的会议纪要"))
        drain()

        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(model.draft, "帮我总结一下今天的会议纪要")
        XCTAssertTrue(model.submissions.isEmpty, "Dictation inserts into composer for review instead of blind send")
        XCTAssertEqual(model.persistedDrafts.last, "帮我总结一下今天的会议纪要")
        let editor = try XCTUnwrap(find(ComposerUIKitTextView.self))
        XCTAssertEqual(editor.text, "帮我总结一下今天的会议纪要")
        XCTAssertFalse(editor.isFirstResponder, "Does not unexpectedly pop keyboard when started unfocused")
    }

    func testLegacyPersistedVoiceModeAlwaysShowsDirectTextComposer() throws {
        ComposerInputModeStore.shared.select(.voice)
        drain()
        XCTAssertNotNil(find(ComposerUIKitTextView.self))
        XCTAssertNotNil(findProbe("composer.voiceButton"))
        XCTAssertNil(find(VoiceHoldTouchView.self))
    }

    func testFirstTimeAsyncPermissionGrantStartsRecordingImmediatelyWithoutSecondTap() {
        speech.synchronousPermissionResult = nil
        XCTAssertTrue(tapButton("composer.voiceButton"))
        XCTAssertEqual(controller.state, .requestingPermission)
        XCTAssertEqual(speech.starts, 0)

        // System permission alert fires willResignActive; must NOT cancel permission prompt.
        NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
        drain()
        XCTAssertEqual(controller.state, .requestingPermission)

        speech.permission?(.success(()))
        drain()
        XCTAssertEqual(controller.state, .recording)
        XCTAssertEqual(speech.starts, 1)
    }

    func testBackgroundingCancelsPendingPermissionAndResigningActiveCancelsActiveRecording() {
        speech.synchronousPermissionResult = nil
        XCTAssertTrue(tapButton("composer.voiceButton"))
        XCTAssertEqual(controller.state, .requestingPermission)
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        drain()
        XCTAssertEqual(controller.state, .idle)
        speech.permission?(.success(()))
        drain()
        XCTAssertEqual(speech.starts, 0)

        speech.synchronousPermissionResult = .success(())
        startVoiceTap()
        NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
        drain()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertTrue(model.submissions.isEmpty)
    }

    func testDictationWithExistingDraftKeepsDraftVisibleAndAppendsTranscribedText() throws {
        model.draft = "请帮我分析一下"
        drain()
        startVoiceTap()
        let visibleEditor = try XCTUnwrap(find(ComposerUIKitTextView.self))
        XCTAssertEqual(visibleEditor.text, "请帮我分析一下")
        XCTAssertFalse(visibleEditor.isUserInteractionEnabled)

        finishVoiceTap()
        speech.result?(.success("第三季度的销售趋势"))
        drain()

        XCTAssertEqual(model.draft, "请帮我分析一下 第三季度的销售趋势")
        XCTAssertTrue(model.submissions.isEmpty)
    }

    func testCancelDuringRecordingAndFinalizingPreservesExistingDraftAndAttachments() {
        model.draft = "原有内容"
        model.attachments = [HomeAttachment()]
        let attachmentID = model.attachments[0].id
        drain()

        startVoiceTap()
        cancelVoiceTap()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(model.draft, "原有内容")
        XCTAssertEqual(model.attachments.map(\.id), [attachmentID])

        startVoiceTap()
        finishVoiceTap()
        XCTAssertEqual(controller.state, .finalizing)
        let oldResult = speech.result
        cancelVoiceTap()
        oldResult?(.success("已取消的结果"))
        drain()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(model.draft, "原有内容")
        XCTAssertEqual(model.attachments.map(\.id), [attachmentID])
    }

    func testDictationStartedWhileEditingCommitsPinyinAndRestoresFocusAfterTranscription() throws {
        let editor = composePinyin()
        startVoiceTap()
        XCTAssertEqual(model.draft, "buhaokan")
        XCTAssertFalse(editor.isFirstResponder)

        finishVoiceTap()
        speech.result?(.success("继续补充"))
        drain()

        XCTAssertEqual(model.draft, "buhaokan 继续补充")
        let restored = try XCTUnwrap(find(ComposerUIKitTextView.self))
        XCTAssertTrue(restored.isFirstResponder)
    }

    func testNewDraftDuringRecognitionIsPreservedAndNeverOverwritten() {
        startVoiceTap()
        finishVoiceTap()
        XCTAssertEqual(controller.state, .finalizing)
        model.draft = "用户选择的新任务"
        drain()
        XCTAssertEqual(controller.state, .idle)
        speech.result?(.success("旧录音文本"))
        drain()
        XCTAssertEqual(model.draft, "用户选择的新任务")
        XCTAssertTrue(model.submissions.isEmpty)
    }

    func testResultRacingWithNewDraftDoesNotOverwriteIt() {
        startVoiceTap()
        finishVoiceTap()
        model.draft = "新草稿"
        speech.result?(.success("旧录音文本"))
        drain()
        XCTAssertEqual(model.draft, "新草稿")
        XCTAssertTrue(model.submissions.isEmpty)
    }

    func testStopAppearingOrPageDisablingCancelsVoiceDictation() {
        startVoiceTap()
        finishVoiceTap()
        model.stop = true
        drain()
        XCTAssertEqual(controller.state, .idle)
        speech.result?(.success("旧结果"))
        drain()
        XCTAssertEqual(model.draft, "")

        model.stop = false
        drain()
        model.attachments = [HomeAttachment()]
        startVoiceTap()
        finishVoiceTap()
        model.isPageActive = false
        drain()
        speech.result?(.success("不能写入隐藏页面"))
        drain()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(model.draft, "")
        XCTAssertEqual(model.attachments.count, 1)
    }

    func testLeavingComposerCancelsRecognitionAndIgnoresLateResult() {
        startVoiceTap()
        finishVoiceTap()
        window.rootViewController = UIViewController()
        drain()
        XCTAssertEqual(controller.state, .idle)
        speech.result?(.success("离开页面后的结果"))
        drain()
        XCTAssertEqual(model.draft, "")
    }

    func testRemoteSendUnavailableStillAllowsDictationAndPersistsDraft() {
        model.canSend = false
        model.attachments = [HomeAttachment()]
        drain()
        startVoiceTap()
        finishVoiceTap()
        speech.result?(.success("电脑上线后发送的任务"))
        drain()
        XCTAssertEqual(model.draft, "电脑上线后发送的任务")
        XCTAssertEqual(model.persistedDrafts.last, model.draft)
        XCTAssertEqual(model.attachments.count, 1)
        XCTAssertTrue(model.submissions.isEmpty)
    }

    func testBusyInputCancelsPreparationAndActiveRecording() {
        speech.synchronousPermissionResult = nil
        XCTAssertTrue(tapButton("composer.voiceButton"))
        model.canStartVoiceInput = false
        drain()
        speech.permission?(.success(()))
        drain()
        XCTAssertEqual(speech.starts, 0)

        speech.synchronousPermissionResult = .success(())
        model.canStartVoiceInput = true
        drain()
        startVoiceTap()
        model.canStartVoiceInput = false
        drain()
        XCTAssertEqual(controller.state, .idle)
    }

    // MARK: - Recommendation, IME, Skills, and Focus regressions

    func testRecommendationCancelsPendingVoicePermission() {
        speech.synchronousPermissionResult = nil
        let home = HomeViewModel(provider: MockHomeContentProvider(), voiceInput: controller)
        controller.requestAndStartRecording()
        XCTAssertEqual(controller.state, .requestingPermission)
        home.selectRecommendationExample("推荐文本")
        speech.permission?(.success(()))
        drain()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(speech.starts, 0)
        XCTAssertEqual(home.draft, "推荐文本")
    }

    func testRecommendationCancelsRecognitionEvenWhenDraftIsUnchanged() {
        let home = HomeViewModel(provider: MockHomeContentProvider(), voiceInput: controller)
        home.draft = "推荐文本"
        XCTAssertTrue(controller.start())
        controller.finish { result in
            if case .success(let text) = result { home.draft = text }
        }
        home.selectRecommendationExample("推荐文本")
        speech.result?(.success("迟到的语音结果"))
        drain()
        XCTAssertEqual(controller.state, .idle)
        XCTAssertEqual(home.draft, "推荐文本")
    }

    func testRecommendationInTextModePreservesAttachmentsAndWaitsForExplicitSend() throws {
        let home = HomeViewModel(provider: MockHomeContentProvider(), voiceInput: controller)
        home.draft = "原有草稿"
        model.attachments = [HomeAttachment()]
        let attachmentID = model.attachments[0].id
        model.acceptsSubmission = true
        window.rootViewController = UIHostingController(rootView: RecommendationComposerHost(model: home, composer: model))
        drain()
        home.selectRecommendationExample("推荐文本")
        drain()
        let editor = try XCTUnwrap(find(ComposerUIKitTextView.self))
        XCTAssertEqual(editor.text, "推荐文本")
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertEqual(model.attachments.map(\.id), [attachmentID])
        XCTAssertTrue(model.submissions.isEmpty)
        XCTAssertEqual(speech.starts, 0)
        let coordinator = try XCTUnwrap(editor.delegate as? ComposerTextEditor.Coordinator)
        coordinator.parent.onSubmit()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["推荐文本"])
        XCTAssertEqual(model.submissions.map { $0.1 }, [true])
        XCTAssertEqual(home.draft, "")
        XCTAssertEqual(editor.text, "")
    }

    func testSendButtonDuringPinyinCompositionClearsDraftAndEditor() {
        model.acceptsSubmission = true
        let editor = composePinyin()
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        coordinator.parent.onSubmit()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["buhaokan"])
        XCTAssertEqual(model.draft, "")
        XCTAssertEqual(editor.text, "")
        XCTAssertNil(editor.markedTextRange)
        editor.resignFirstResponder()
        drain()
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertEqual(model.draft, "")
        XCTAssertEqual(editor.text, "")
        editor.becomeFirstResponder()
        drain()
        XCTAssertEqual(editor.text, "")
        editor.insertText("下一条")
        drain()
        XCTAssertEqual(model.draft, "下一条")
    }

    func testRejectedSendDuringPinyinCompositionRetainsDraft() {
        let editor = composePinyin()
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        coordinator.parent.onSubmit()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["buhaokan"])
        XCTAssertEqual(model.draft, "buhaokan")
        XCTAssertEqual(editor.text, "buhaokan")
        XCTAssertTrue(editor.isFirstResponder)
    }

    func testReturnDuringPinyinCompositionDoesNotSubmit() {
        let editor = composePinyin()
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        XCTAssertTrue(coordinator.textView(editor, shouldChangeTextIn: editor.selectedRange,
                                           replacementText: "\n"))
        XCTAssertTrue(model.submissions.isEmpty)
        XCTAssertNotNil(editor.markedTextRange)
    }

    func testUnavailableSendPreservesActiveCompositionAndAttachments() {
        let editor = composePinyin()
        model.canSend = false
        model.attachments = [HomeAttachment()]
        drain()
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        coordinator.parent.onSubmit()
        drain()
        XCTAssertTrue(model.submissions.isEmpty)
        XCTAssertEqual(model.draft, "buhaokan")
        XCTAssertNotNil(editor.markedTextRange)
        XCTAssertTrue(editor.isFirstResponder)
        XCTAssertEqual(model.attachments.count, 1)
    }

    func testSendingMixedTextWithCompositionPreservesFullPayload() {
        model.draft = "已选中文🙂\n"
        model.attachments = [HomeAttachment()]
        model.acceptsSubmission = true
        drain()
        let editor = find(ComposerUIKitTextView.self)!
        editor.becomeFirstResponder()
        editor.selectedRange = NSRange(location: editor.text.utf16.count, length: 0)
        editor.setMarkedText("buhaokan", selectedRange: NSRange(location: 8, length: 0))
        editor.delegate?.textViewDidChange?(editor)
        drain()
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        coordinator.parent.onSubmit()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["已选中文🙂\nbuhaokan"])
        XCTAssertEqual(model.submissions.map { $0.1 }, [true])
        XCTAssertEqual(model.draft, "")
        XCTAssertEqual(editor.text, "")
    }

    func testCommittedTextKeyboardReturnAllowsNewlineInsteadOfSending() {
        model.draft = "已确认中文 English 🙂"
        model.acceptsSubmission = true
        drain()
        let editor = find(ComposerUIKitTextView.self)!
        editor.becomeFirstResponder()
        drain()
        XCTAssertEqual(editor.returnKeyType, .default)
        let coordinator = editor.delegate as! ComposerTextEditor.Coordinator
        XCTAssertTrue(coordinator.textView(editor, shouldChangeTextIn: editor.selectedRange,
                                           replacementText: "\n"))
        drain()
        XCTAssertTrue(model.submissions.isEmpty)
        XCTAssertEqual(model.draft, "已确认中文 English 🙂")
        XCTAssertEqual(editor.text, "已确认中文 English 🙂")
    }

    func testRejectedCompositionCanBeEditedAndRetried() {
        let editor = composePinyin()
        (editor.delegate as! ComposerTextEditor.Coordinator).parent.onSubmit()
        drain()
        editor.insertText("，再试一次")
        drain()
        XCTAssertEqual(model.draft, "buhaokan，再试一次")
        model.acceptsSubmission = true
        (editor.delegate as! ComposerTextEditor.Coordinator).parent.onSubmit()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["buhaokan", "buhaokan，再试一次"])
        XCTAssertEqual(model.draft, "")
        XCTAssertEqual(editor.text, "")
    }

    func testDeferredClearAndFailureRestorationAfterCompositionSend() {
        model.acceptsSubmission = true
        model.clearsDraftOnSubmission = false
        let editor = composePinyin()
        (editor.delegate as! ComposerTextEditor.Coordinator).parent.onSubmit()
        editor.resignFirstResponder()
        drain()
        XCTAssertEqual(model.submissions.map { $0.0 }, ["buhaokan"])
        XCTAssertEqual(model.draft, "buhaokan")
        XCTAssertNil(editor.markedTextRange)
        model.draft = ""
        drain()
        XCTAssertEqual(editor.text, "")
        model.draft = "buhaokan"
        drain()
        XCTAssertEqual(editor.text, "buhaokan")
        XCTAssertNil(editor.markedTextRange)
    }

    func testRetainedHiddenEditorCannotKeepFocusAndRestoresItsDraft() {
        model.draft = "切换后保留的草稿"
        model.attachments = [HomeAttachment()]
        drain()
        let editor = find(ComposerUIKitTextView.self)!
        editor.becomeFirstResponder()
        drain()
        model.isPageActive = false
        drain()
        XCTAssertFalse(editor.isUserInteractionEnabled)
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertEqual(model.draft, "切换后保留的草稿")
        model.isPageActive = true
        drain()
        XCTAssertTrue(editor.isUserInteractionEnabled)
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertEqual(model.attachments.count, 1)
    }

    func testSelectedChipsKeepTapOrderWhenCatalogOrderChanges() {
        let plan = CloudCatalog.Skill(id: "create-plan", version: "1")
        let doc = CloudCatalog.Skill(id: "docx", version: "1")
        let content = CloudCatalog.Skill(id: "content-planner", version: "1")
        var draft = [plan, doc, content]
        let binding = Binding(get: { draft }, set: { draft = $0 })
        var selection = ComposerSkillSelection(options: [plan, content, doc], selected: binding, editable: true)
        XCTAssertEqual(selection.chosen, [plan, doc, content])
        selection = ComposerSkillSelection(options: [doc, content, plan], selected: binding, editable: true)
        XCTAssertEqual(selection.chosen, [plan, doc, content])
        draft.removeAll { $0 == doc }
        draft.append(doc)
        XCTAssertEqual(selection.chosen, [plan, content, doc])
    }

    func testManySelectedSkillsGrowComposerAndPreserveEditing() throws {
        let probe = try XCTUnwrap(model.composerSizeProbe)
        let editor = try XCTUnwrap(find(ComposerUIKitTextView.self))
        model.attachments = [HomeAttachment()]
        model.draft = "Existing draft"
        model.skillOptions = (0..<10).map { CloudCatalog.Skill(id: "skill-\($0)", version: "1") }
        drain()
        let originalHeight = probe.bounds.height
        model.selectedSkills = Array(model.skillOptions.prefix(2))
        drain()
        let initialTagsHeight = probe.bounds.height
        XCTAssertGreaterThan(initialTagsHeight, originalHeight)
        editor.becomeFirstResponder()
        model.selectedSkills = model.skillOptions
        drain()
        XCTAssertGreaterThan(probe.bounds.height, initialTagsHeight)
        XCTAssertTrue(editor.isFirstResponder)
        XCTAssertEqual(editor.text, model.draft)
        XCTAssertEqual(model.attachments.count, 1)
        let tallHeight = probe.bounds.height
        model.viewportHeight = 390
        model.draft = Array(repeating: "Long editable line", count: 25).joined(separator: "\n")
        drain()
        XCTAssertLessThan(probe.bounds.height, tallHeight)
        XCTAssertLessThan(probe.bounds.height, model.viewportHeight)
        XCTAssertTrue(editor.isFirstResponder)
        XCTAssertEqual(editor.text, model.draft)
        let tags = try XCTUnwrap(find(UIScrollView.self))
        XCTAssertFalse(tags === editor || editor.isDescendant(of: tags))
        let overflow = tags.contentSize.height - tags.bounds.height
        XCTAssertGreaterThan(overflow, 0)
        let editorFrame = editor.convert(editor.bounds, to: window)
        tags.setContentOffset(CGPoint(x: 0, y: overflow), animated: false)
        drain()
        XCTAssertEqual(tags.contentOffset.y, overflow, accuracy: 1)
        XCTAssertEqual(editor.convert(editor.bounds, to: window), editorFrame)
        XCTAssertTrue(editor.isFirstResponder)
        model.viewportHeight = 780
        model.draft = "Existing draft"
        model.selectedSkills.removeAll()
        drain()
        XCTAssertEqual(probe.bounds.height, originalHeight, accuracy: 1)
        XCTAssertTrue(editor.isFirstResponder)
    }

    func testEmptyComposerKeepsFocusedLayoutBeforeAndAfterEditing() throws {
        let editor = try XCTUnwrap(find(ComposerUIKitTextView.self))
        let probe = try XCTUnwrap(model.composerSizeProbe)
        let initialHeight = probe.bounds.height
        let initialWidth = editor.bounds.width
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertGreaterThan(initialHeight, 100, "Reserve both the editor and toolbar rows")

        editor.becomeFirstResponder()
        drain()
        XCTAssertTrue(editor.isFirstResponder)
        XCTAssertEqual(probe.bounds.height, initialHeight, accuracy: 1)
        XCTAssertEqual(editor.bounds.width, initialWidth, accuracy: 1)

        editor.resignFirstResponder()
        NotificationCenter.default.post(name: UIResponder.keyboardWillHideNotification, object: nil)
        drain()
        XCTAssertFalse(editor.isFirstResponder)
        XCTAssertEqual(probe.bounds.height, initialHeight, accuracy: 1)
        XCTAssertEqual(editor.bounds.width, initialWidth, accuracy: 1)
    }
}
