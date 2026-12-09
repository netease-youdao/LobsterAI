import XCTest
import UIKit

private final class DeferredSpeechService: SpeechTranscriptionServicing {
    var permissions = [(Result<Void, SpeechTranscriptionError>) -> Void]()
    var synchronousPermissionResult: Result<Void, SpeechTranscriptionError>?
    var starts = 0
    var cancellations = 0
    var complete: ((Result<String, SpeechTranscriptionError>) -> Void)?
    var partial: ((String) -> Void)?
    var level: ((CGFloat) -> Void)?
    func prepare(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void) {
        if let result = synchronousPermissionResult {
            completion(result)
            return
        }
        permissions.append(completion)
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
        complete = completion
    }
    func finish() { complete?(.success("录音文本")) }
    func cancel() { cancellations += 1 }
}

@MainActor final class DirectVoiceComposerTests: XCTestCase {
    private func drain() { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }

    func testCancelledControllerIsNotRetainedByServiceCallbacksOrTimeout() {
        let service = DeferredSpeechService()
        var controller: VoiceInputController? = VoiceInputController(service: service)
        weak var releasedController = controller
        XCTAssertTrue(controller!.start())
        controller!.cancel()
        controller = nil
        drain()
        XCTAssertNil(releasedController)
        // Deliberately keep the service and its old callbacks alive.
        service.partial?("迟到临时文本")
        service.complete?(.failure(.interrupted))
        drain()
        XCTAssertEqual(service.cancellations, 1)
    }

    func testQueuedOldRecordingCallbacksCannotChangeANewerRecording() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        XCTAssertTrue(controller.start())
        // The service has delivered these callbacks, but their main-queue work
        // has not run yet when cancellation and the next hold occur.
        service.partial?("旧临时文本")
        service.complete?(.success("旧识别结果"))
        controller.cancel()
        XCTAssertTrue(controller.start())
        drain()
        XCTAssertEqual(controller.state, .recording)
        XCTAssertEqual(controller.transcript, "")
        XCTAssertNil(controller.userMessage)
        var received: String?
        controller.finish { received = try? $0.get() }
        drain()
        XCTAssertEqual(received, "录音文本")
        XCTAssertEqual(controller.state, .idle)
    }

    func testOldFailureCannotCompleteANewerFinalization() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        XCTAssertTrue(controller.start())
        let oldCompletion = service.complete
        controller.cancel()
        XCTAssertTrue(controller.start())
        oldCompletion?(.failure(.recognizerUnavailable))
        var received: String?
        controller.finish { received = try? $0.get() }
        drain()
        XCTAssertEqual(received, "录音文本")
        XCTAssertNil(controller.userMessage)
    }

    func testOnlyEmptyUnfocusedAvailableEditorAcceptsDirectHold() {
        XCTAssertTrue(VoiceHoldPreparation.isAvailable(text: "", isFocused: false,
            isExpanded: false, canStartVoiceInput: true, hasStopControl: false))
        for text in ["草稿", " ", "\n", "zhong"] {
            XCTAssertFalse(VoiceHoldPreparation.isAvailable(text: text, isFocused: false,
                isExpanded: false, canStartVoiceInput: true, hasStopControl: false))
        }
        for blocked in 0..<4 {
            XCTAssertFalse(VoiceHoldPreparation.isAvailable(text: "", isFocused: blocked == 0,
                isExpanded: blocked == 1, canStartVoiceInput: blocked != 2, hasStopControl: blocked == 3))
        }
    }

    func testReleaseBeforePermissionCompletesNeverRecords() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        let hold = VoiceHoldPreparation()
        hold.begin(prepare: controller.prepare) { _ = controller.start() }
        XCTAssertTrue(hold.cancel())
        controller.cancel()
        service.permissions[0](.success(()))
        drain()
        XCTAssertEqual(service.starts, 0)
        XCTAssertEqual(controller.state, .idle)
    }

    func testOldPermissionResponseCannotDisruptANewerHold() {
        for oldResult: Result<Void, SpeechTranscriptionError> in [.success(()), .failure(.microphonePermissionDenied)] {
            let service = DeferredSpeechService()
            let controller = VoiceInputController(service: service)
            let hold = VoiceHoldPreparation()
            hold.begin(prepare: controller.prepare) { _ = controller.start() }
            hold.cancel()
            controller.cancel()
            hold.begin(prepare: controller.prepare) { _ = controller.start() }
            service.permissions[0](oldResult)
            drain()
            XCTAssertEqual(controller.state, .requestingPermission)
            XCTAssertNil(controller.userMessage)
            XCTAssertEqual(service.starts, 0)
            service.permissions[1](.success(()))
            drain()
            XCTAssertEqual(controller.state, .recording)
            XCTAssertEqual(service.starts, 1)
            controller.cancel()
        }
    }

    func testDeniedPermissionDoesNotStartAndNextHoldCanRetry() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        let hold = VoiceHoldPreparation()
        hold.begin(prepare: controller.prepare) { _ = controller.start() }
        service.permissions[0](.failure(.microphonePermissionDenied))
        drain()
        XCTAssertEqual(service.starts, 0)
        XCTAssertNotNil(controller.userMessage)
        controller.clearMessage()
        hold.begin(prepare: controller.prepare) { _ = controller.start() }
        service.permissions[1](.success(()))
        drain()
        XCTAssertEqual(service.starts, 1)
        controller.cancel()
    }

    func testActiveHoldPreparesOnceAndUsesExistingFinishFlow() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        let hold = VoiceHoldPreparation()
        hold.begin(prepare: controller.prepare) { _ = controller.start() }
        service.permissions[0](.success(()))
        drain()
        service.permissions[0](.success(()))
        drain()
        XCTAssertEqual(service.starts, 1)
        XCTAssertFalse(hold.cancel())
        var result: String?
        controller.finish { result = try? $0.get() }
        drain()
        XCTAssertEqual(result, "录音文本")
        XCTAssertEqual(controller.state, .idle)
    }

    func testLateSuccessAfterHoldCancellationDoesNotCallReady() {
        let hold = VoiceHoldPreparation()
        var callbacks = [(Bool) -> Void]()
        var starts = 0
        hold.begin(prepare: { callbacks.append($0) }) { starts += 1 }
        hold.cancel()
        hold.begin(prepare: { callbacks.append($0) }) { starts += 1 }
        callbacks[0](true)
        XCTAssertEqual(starts, 0)
        callbacks[1](true)
        callbacks[1](true)
        XCTAssertEqual(starts, 1)
    }

    func testTapToRecordStartsImmediatelyWithoutRequestingPermissionFlickerWhenGranted() {
        let service = DeferredSpeechService()
        service.synchronousPermissionResult = .success(())
        let controller = VoiceInputController(service: service)
        var observedStates: [VoiceInputState] = []
        let cancellable = controller.$state.sink { observedStates.append($0) }
        var didStart: Bool?
        controller.requestAndStartRecording { didStart = $0 }
        XCTAssertEqual(didStart, true)
        XCTAssertEqual(controller.state, .recording)
        XCTAssertEqual(service.starts, 1)
        XCTAssertEqual(observedStates, [.idle, .recording])
        controller.cancel()
        withExtendedLifetime(cancellable) {}
    }

    func testTapToRecordStartsImmediatelyAfterFirstTimeAsyncPermissionGrant() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        var didStart: Bool?
        controller.requestAndStartRecording { didStart = $0 }
        XCTAssertEqual(controller.state, .requestingPermission)
        XCTAssertEqual(service.starts, 0)
        service.permissions[0](.success(()))
        drain()
        XCTAssertEqual(didStart, true)
        XCTAssertEqual(controller.state, .recording)
        XCTAssertEqual(service.starts, 1)
        controller.cancel()
    }

    func testTapToRecordRespectsCancellationAndEligibilityBeforeAsyncPermissionResolves() {
        let service = DeferredSpeechService()
        let controller = VoiceInputController(service: service)
        controller.requestAndStartRecording()
        XCTAssertEqual(controller.state, .requestingPermission)
        controller.cancel()
        service.permissions[0](.success(()))
        drain()
        XCTAssertEqual(service.starts, 0)
        XCTAssertEqual(controller.state, .idle)

        var canStillStart = true
        var didStart: Bool?
        controller.requestAndStartRecording(canStillStart: { canStillStart }) { didStart = $0 }
        canStillStart = false
        service.permissions[1](.success(()))
        drain()
        XCTAssertEqual(didStart, false)
        XCTAssertEqual(service.starts, 0)
        XCTAssertEqual(controller.state, .idle)
    }

    func testAudioLevelMeteringMapsSilenceAndSpeechAndFeedsMeter() {
        let silence: [Int16] = Array(repeating: 0, count: 160)
        let silentLevel = silence.withUnsafeBufferPointer {
            VoiceAudioLevelMetering.normalizedLevel(pcmInt16Samples: $0.baseAddress!, frameCount: $0.count)
        }
        XCTAssertEqual(silentLevel, 0, accuracy: 0.001)

        let speech: [Int16] = (0..<160).map { Int16(sin(Double($0) * 0.2) * 4000) }
        let speechLevel = speech.withUnsafeBufferPointer {
            VoiceAudioLevelMetering.normalizedLevel(pcmInt16Samples: $0.baseAddress!, frameCount: $0.count)
        }
        XCTAssertGreaterThan(speechLevel, 0.35)
        XCTAssertLessThan(speechLevel, 1.0)

        let loud: [Int16] = Array(repeating: Int16.max, count: 160)
        let loudLevel = loud.withUnsafeBufferPointer {
            VoiceAudioLevelMetering.normalizedLevel(pcmInt16Samples: $0.baseAddress!, frameCount: $0.count)
        }
        XCTAssertEqual(loudLevel, 1.0, accuracy: 0.001)

        let service = DeferredSpeechService()
        service.synchronousPermissionResult = .success(())
        let controller = VoiceInputController(service: service)
        controller.requestAndStartRecording()
        service.level?(0.8)
        RunLoop.main.run(until: Date().addingTimeInterval(0.14))
        XCTAssertFalse(controller.meter.samples.isEmpty)
        XCTAssertGreaterThan(controller.meter.samples.max() ?? 0, 0.2)
        controller.cancel()
        XCTAssertTrue(controller.meter.samples.isEmpty)
        XCTAssertEqual(controller.meter.elapsedSeconds, 0)
    }
}
