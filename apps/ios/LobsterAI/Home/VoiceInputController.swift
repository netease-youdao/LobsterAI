import AVFoundation
import Combine
import CoreGraphics
import Foundation
import os.log

enum VoiceInputState: Equatable {
    case idle
    case requestingPermission
    case recording
    case finalizing
}

enum SpeechTranscriptionError: LocalizedError, Equatable {
    case authenticationRequired
    case accountUnavailable
    case microphonePermissionDenied
    case recognizerUnavailable
    case audioInputUnavailable
    case recordingFailed
    case noSpeechDetected
    case quotaExceeded
    case invalidAudio
    case interrupted

    var errorDescription: String? {
        switch self {
        case .authenticationRequired:
            return L10n.source("请先登录，再使用语音输入。")
        case .accountUnavailable:
            return L10n.source("当前账号暂时无法使用语音输入。")
        case .microphonePermissionDenied:
            return L10n.source("未获得麦克风权限，请在系统设置中允许 LobsterAI 使用麦克风。")
        case .recognizerUnavailable:
            return L10n.source("语音识别服务暂不可用，请检查网络后重试。")
        case .audioInputUnavailable:
            return L10n.source("当前无法获取麦克风输入，请检查音频设备后重试。")
        case .recordingFailed:
            return L10n.source("录音启动失败，请稍后重试。")
        case .noSpeechDetected:
            return L10n.source("没有识别到有效语音，请重新说一遍。")
        case .quotaExceeded:
            return L10n.source("今日语音识别额度已用完，请明天再试。")
        case .invalidAudio:
            return L10n.source("录音格式异常，请重新录制。")
        case .interrupted:
            return L10n.source("录音已被系统中断，请重新录制。")
        }
    }
}

protocol SpeechTranscriptionServicing: AnyObject {
    func prepare(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void)
    func start(
        partialResult: @escaping (String) -> Void,
        completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void
    ) throws
    func start(
        partialResult: @escaping (String) -> Void,
        audioLevel: @escaping (CGFloat) -> Void,
        completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void
    ) throws
    func finish()
    func cancel()
}

extension SpeechTranscriptionServicing {
    func start(
        partialResult: @escaping (String) -> Void,
        audioLevel: @escaping (CGFloat) -> Void,
        completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void
    ) throws {
        try start(partialResult: partialResult, completion: completion)
    }
}

enum VoiceAudioLevelMetering {
    private static let minimumDecibels: Double = -48
    private static let maximumDecibels: Double = -8

    static func normalizedLevel(rms: Double) -> CGFloat {
        guard rms.isFinite, rms > 0 else { return 0 }
        let decibels = 20 * log10(rms)
        let clamped = min(max((decibels - minimumDecibels) / (maximumDecibels - minimumDecibels), 0), 1)
        return CGFloat(pow(clamped, 0.85))
    }

    static func normalizedLevel(pcmInt16Samples samples: UnsafePointer<Int16>, frameCount: Int) -> CGFloat {
        guard frameCount > 0 else { return 0 }
        var sumSquares: Double = 0
        let scale = Double(Int16.max)
        for index in 0..<frameCount {
            let normalized = Double(samples[index]) / scale
            sumSquares += normalized * normalized
        }
        return normalizedLevel(rms: sqrt(sumSquares / Double(frameCount)))
    }
}

/// Isolated high-frequency metering store so ~17Hz waveform updates only redraw
/// the waveform/timer subviews instead of re-evaluating the enclosing composer.
final class VoiceRecordingMeter: ObservableObject {
    static let sampleCapacity = 72
    static let tickInterval: TimeInterval = 0.06

    @Published private(set) var samples: [CGFloat] = []
    @Published private(set) var elapsedSeconds: Int = 0
    @Published private(set) var currentLevel: CGFloat = 0

    private var timer: Timer?
    private var startedUptime: TimeInterval?
    private var pendingPeak: CGFloat = 0
    private var smoothedLevel: CGFloat = 0

    deinit {
        timer?.invalidate()
    }

    func start() {
        timer?.invalidate()
        samples = []
        elapsedSeconds = 0
        currentLevel = 0
        pendingPeak = 0
        smoothedLevel = 0
        startedUptime = ProcessInfo.processInfo.systemUptime
        let tickTimer = Timer(timeInterval: Self.tickInterval, repeats: true) { [weak self] _ in
            self?.tick()
        }
        timer = tickTimer
        RunLoop.main.add(tickTimer, forMode: .common)
    }

    func ingest(level: CGFloat) {
        let clamped = min(max(level.isFinite ? level : 0, 0), 1)
        if clamped > pendingPeak {
            pendingPeak = clamped
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        pendingPeak = 0
        smoothedLevel = 0
        currentLevel = 0
    }

    func reset() {
        stop()
        startedUptime = nil
        if !samples.isEmpty { samples = [] }
        if elapsedSeconds != 0 { elapsedSeconds = 0 }
    }

    private func tick() {
        let raw = pendingPeak
        pendingPeak = 0
        if raw >= smoothedLevel {
            smoothedLevel = smoothedLevel * 0.25 + raw * 0.75
        } else {
            smoothedLevel = smoothedLevel * 0.62 + raw * 0.38
        }
        let displayLevel: CGFloat = smoothedLevel < 0.04 ? 0 : smoothedLevel
        currentLevel = displayLevel
        var nextSamples = samples
        nextSamples.append(displayLevel)
        if nextSamples.count > Self.sampleCapacity {
            nextSamples.removeFirst(nextSamples.count - Self.sampleCapacity)
        }
        samples = nextSamples

        if let startedUptime {
            let elapsed = Int(max(0, ProcessInfo.processInfo.systemUptime - startedUptime))
            if elapsed != elapsedSeconds {
                elapsedSeconds = elapsed
            }
        }
    }
}

final class VoiceInputController: ObservableObject {
    static let maximumRecordingDuration: TimeInterval = 60

    private var analyticsPreparation: AnalyticsUserAction?
    private var analyticsRecording: AnalyticsOperation?
    private var analyticsReleased = false
    private var analyticsRecordingStart: TimeInterval?

    @Published private(set) var state: VoiceInputState = .idle {
        didSet {
            if state != oldValue { DiagnosticLog.record("voice_state from=\(oldValue) to=\(state)") }
        }
    }
    @Published private(set) var transcript = ""
    @Published private(set) var didReachRecordingLimit = false
    @Published var userMessage: String?

    let meter = VoiceRecordingMeter()

    private let service: SpeechTranscriptionServicing
    private var preparationID: UUID?
    // Service callbacks can already be queued when cancel/start replaces a recording.
    private var recordingID: UUID?
    private var recordingTimeout: DispatchWorkItem?
    private var finalizationFallbackTranscript = ""

    init(service: SpeechTranscriptionServicing = OnlineSpeechTranscriptionService()) {
        self.service = service
    }

    var isActive: Bool {
        state == .recording || state == .finalizing
    }

    func requestAndStartRecording(
        canStillStart: @escaping () -> Bool = { true },
        completion: ((Bool) -> Void)? = nil
    ) {
        guard state == .idle else {
            completion?(false)
            return
        }

        let id = UUID()
        preparationID = id
        var inPrepareCall = true
        var didFinishSynchronously = false
        let preparation = AppAnalytics.beginUserAction(.voice, [.operation: "request_dictation"])
        analyticsPreparation = preparation
        os_log("Voice input tap-to-record preparation started", log: AppLog.speech, type: .info)

        let resolve: (Result<Void, SpeechTranscriptionError>) -> Void = { [weak self] result in
            guard let self = self else { return }
            guard self.preparationID == id,
                  self.state == .idle || self.state == .requestingPermission else {
                os_log("Voice permission result ignored; reason=stale_request", log: AppLog.speech, type: .debug)
                return
            }
            self.preparationID = nil
            self.analyticsPreparation = nil
            if self.state == .requestingPermission {
                self.state = .idle
            }
            switch result {
            case .success:
                os_log("Voice input permission preparation succeeded", log: AppLog.speech, type: .info)
                guard canStillStart() else {
                    preparation.finish(outcome: "blocked", reason: "ineligible")
                    os_log("Voice input start skipped after permission; reason=ineligible", log: AppLog.speech, type: .debug)
                    completion?(false)
                    return
                }
                let started = self.start()
                preparation.finish(outcome: started ? "started" : "failed", reason: started ? nil : "recording_start")
                completion?(started)
            case .failure(let error):
                preparation.finish(outcome: "failed", reason: String(describing: error))
                DiagnosticLog.record("voice_prepare_failed reason=\(error)")
                self.userMessage = error.localizedDescription
                os_log(
                    "Voice input permission preparation failed; error=%{public}@",
                    log: AppLog.speech,
                    type: .error,
                    String(describing: error)
                )
                completion?(false)
            }
        }

        service.prepare { result in
            if inPrepareCall && Thread.isMainThread {
                didFinishSynchronously = true
                resolve(result)
            } else {
                DispatchQueue.main.async {
                    resolve(result)
                }
            }
        }
        inPrepareCall = false
        if !didFinishSynchronously && preparationID == id {
            state = .requestingPermission
        }
    }

    func prepare(completion: @escaping (Bool) -> Void) {
        guard state == .idle else {
            completion(false)
            return
        }

        let id = UUID()
        preparationID = id
        state = .requestingPermission
        os_log("Voice input permission preparation started", log: AppLog.speech, type: .info)
        service.prepare { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard self.state == .requestingPermission, self.preparationID == id else {
                    os_log("Voice permission result ignored; reason=stale_request", log: AppLog.speech, type: .debug)
                    return
                }
                self.preparationID = nil
                self.state = .idle
                switch result {
                case .success:
                    os_log("Voice input permission preparation succeeded", log: AppLog.speech, type: .info)
                    completion(true)
                case .failure(let error):
                    DiagnosticLog.record("voice_prepare_failed reason=\(error)")
                    self.userMessage = error.localizedDescription
                    os_log(
                        "Voice input permission preparation failed; error=%{public}@",
                        log: AppLog.speech,
                        type: .error,
                        String(describing: error)
                    )
                    completion(false)
                }
            }
        }
    }

    func start() -> Bool {
        guard state == .idle else { return false }
        transcript = ""
        finalizationFallbackTranscript = ""
        didReachRecordingLimit = false
        let id = UUID()
        recordingID = id
        analyticsReleased = false
        analyticsRecording = AppAnalytics.begin(.voice, [.operation: "record"])
        analyticsRecordingStart = ProcessInfo.processInfo.systemUptime

        do {
            try service.start(
                partialResult: { [weak self] text in
                    DispatchQueue.main.async {
                        guard let self = self, self.recordingID == id,
                              self.state == .recording else { return }
                        self.transcript = text
                    }
                },
                audioLevel: { [weak self] level in
                    DispatchQueue.main.async {
                        guard let self = self, self.recordingID == id,
                              self.state == .recording else { return }
                        self.meter.ingest(level: level)
                    }
                },
                completion: { [weak self] result in
                    DispatchQueue.main.async {
                        guard let self = self else { return }
                        guard self.recordingID == id else {
                            os_log("Voice result ignored; reason=stale_recording", log: AppLog.speech, type: .debug)
                            return
                        }
                        self.complete(with: result)
                    }
                }
            )
            state = .recording
            meter.start()
            let timeout = DispatchWorkItem { [weak self] in
                guard let self = self, self.recordingID == id, self.state == .recording else { return }
                os_log("Voice transcription reached maximum duration", log: AppLog.speech, type: .info)
                self.didReachRecordingLimit = true
            }
            recordingTimeout?.cancel()
            recordingTimeout = timeout
            DispatchQueue.main.asyncAfter(
                deadline: .now() + Self.maximumRecordingDuration,
                execute: timeout
            )
            os_log("Voice transcription started", log: AppLog.speech, type: .info)
            return true
        } catch let error as SpeechTranscriptionError {
            userMessage = error.localizedDescription
            os_log(
                "Voice transcription failed to start; error=%{public}@",
                log: AppLog.speech,
                type: .error,
                String(describing: error)
            )
        } catch {
            userMessage = SpeechTranscriptionError.recordingFailed.localizedDescription
            os_log("Voice transcription failed to start", log: AppLog.speech, type: .error)
        }
        analyticsRecording?.record(stage: "end", outcome: "failed", fields: [.reasonCode: "recording_start"])
        analyticsRecording = nil; analyticsRecordingStart = nil
        recordingID = nil
        meter.reset()
        state = .idle
        return false
    }

    func recordRelease(_ outcome: String) {
        guard analyticsRecording != nil, !analyticsReleased, ["manual", "time_limit", "cancel"].contains(outcome) else { return }
        analyticsReleased = true
        analyticsRecording?.record(stage: "release", outcome: outcome)
    }

    func finish(completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void) {
        guard state == .recording else {
            completion(.failure(.noSpeechDetected))
            return
        }
        analyticsRecording?.record(stage: "recording_end", outcome: "success", fields: [.recordingMS: String(Int(max(0, ProcessInfo.processInfo.systemUptime - (analyticsRecordingStart ?? ProcessInfo.processInfo.systemUptime)) * 1_000))])
        meter.stop()
        state = .finalizing
        didReachRecordingLimit = false
        recordingTimeout?.cancel()
        recordingTimeout = nil
        finalizationFallbackTranscript = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        finalResultHandler = completion
        service.finish()
        os_log("Voice transcription finalization requested", log: AppLog.speech, type: .debug)
    }

    func cancel(showInterruptionMessage: Bool = false) {
        analyticsPreparation?.finish(outcome: "cancelled")
        analyticsPreparation = nil
        let wasActive = state != .idle
        analyticsRecording?.record(stage: "end", outcome: "cancelled", fields: [.reasonCode: showInterruptionMessage ? "interrupted" : "user"])
        analyticsRecording = nil; analyticsRecordingStart = nil
        preparationID = nil
        recordingID = nil
        recordingTimeout?.cancel()
        recordingTimeout = nil
        finalResultHandler = nil
        finalizationFallbackTranscript = ""
        meter.reset()
        service.cancel()
        state = .idle
        transcript = ""
        didReachRecordingLimit = false
        if showInterruptionMessage && wasActive {
            userMessage = SpeechTranscriptionError.interrupted.localizedDescription
        }
        if wasActive {
            os_log("Voice transcription cancelled", log: AppLog.speech, type: .debug)
        }
    }

    func clearMessage() {
        userMessage = nil
    }

    private var finalResultHandler: ((Result<String, SpeechTranscriptionError>) -> Void)?

    private func complete(with result: Result<String, SpeechTranscriptionError>) {
        guard state == .recording || state == .finalizing else { return }
        switch result {
        case .success: DiagnosticLog.record("voice_result success=true")
        case .failure(let error): DiagnosticLog.record("voice_result success=false reason=\(error)")
        }
        switch result {
        case .success(let text):
            let hasTranscript = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            analyticsRecording?.record(stage: "end", outcome: hasTranscript ? "success" : "failed",
                fields: hasTranscript ? [.hasTranscript: "true"] : [.hasTranscript: "false", .reasonCode: "noSpeechDetected"])
        case .failure(let error):
            if error == .noSpeechDetected && !finalizationFallbackTranscript.isEmpty {
                analyticsRecording?.record(stage: "end", outcome: "success", fields: [.hasTranscript: "true"])
            } else {
                analyticsRecording?.record(stage: "end", outcome: "failed", fields: [.reasonCode: String(describing: error)])
            }
        }
        analyticsRecording = nil; analyticsRecordingStart = nil
        let handler = finalResultHandler
        recordingID = nil
        let fallbackTranscript = finalizationFallbackTranscript
        recordingTimeout?.cancel()
        recordingTimeout = nil
        finalResultHandler = nil
        finalizationFallbackTranscript = ""
        meter.reset()
        state = .idle

        switch result {
        case .success(let text):
            let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !normalized.isEmpty else {
                transcript = ""
                userMessage = SpeechTranscriptionError.noSpeechDetected.localizedDescription
                handler?(.failure(.noSpeechDetected))
                return
            }
            transcript = normalized
            os_log(
                "Voice transcription completed; character_count=%{public}ld",
                log: AppLog.speech,
                type: .info,
                normalized.count
            )
            handler?(.success(normalized))
        case .failure(let error):
            if error == .noSpeechDetected && !fallbackTranscript.isEmpty {
                transcript = fallbackTranscript
                os_log(
                    "Voice transcription used partial fallback; character_count=%{public}ld",
                    log: AppLog.speech,
                    type: .info,
                    fallbackTranscript.count
                )
                handler?(.success(fallbackTranscript))
                return
            }
            transcript = ""
            userMessage = error.localizedDescription
            os_log(
                "Voice transcription failed; error=%{public}@",
                log: AppLog.speech,
                type: .error,
                String(describing: error)
            )
            handler?(.failure(error))
        }
    }
}

struct MobileAsrRecognizeResponse: Decodable {
    let requestId: String
    let text: String
    let result: [String]
    let durationSeconds: Int
    let usedSecondsToday: Int
    let remainingSecondsToday: Int
    let limitSecondsToday: Int
}

enum PCM16WAVEncoder {
    static let sampleRate = 16_000
    static let channelCount = 1
    static let bitsPerSample = 16
    static let maximumFrames = sampleRate * 60

    static func encode(pcmData: Data) -> Data? {
        guard !pcmData.isEmpty,
              pcmData.count.isMultiple(of: MemoryLayout<Int16>.size),
              pcmData.count <= maximumFrames * MemoryLayout<Int16>.size,
              let dataSize = UInt32(exactly: pcmData.count) else { return nil }

        var wav = Data(capacity: 44 + pcmData.count)
        wav.append(Data("RIFF".utf8))
        appendLittleEndian(UInt32(36) + dataSize, to: &wav)
        wav.append(Data("WAVEfmt ".utf8))
        appendLittleEndian(UInt32(16), to: &wav)
        appendLittleEndian(UInt16(1), to: &wav)
        appendLittleEndian(UInt16(channelCount), to: &wav)
        appendLittleEndian(UInt32(sampleRate), to: &wav)
        let byteRate = sampleRate * channelCount * bitsPerSample / 8
        appendLittleEndian(UInt32(byteRate), to: &wav)
        let blockAlign = channelCount * bitsPerSample / 8
        appendLittleEndian(UInt16(blockAlign), to: &wav)
        appendLittleEndian(UInt16(bitsPerSample), to: &wav)
        wav.append(Data("data".utf8))
        appendLittleEndian(dataSize, to: &wav)
        wav.append(pcmData)
        return wav
    }

    private static func appendLittleEndian<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
        var littleEndian = value.littleEndian
        withUnsafeBytes(of: &littleEndian) { data.append(contentsOf: $0) }
    }
}

final class OnlineSpeechTranscriptionService: SpeechTranscriptionServicing {
    private enum Limit {
        static let requestTimeout: TimeInterval = 60
    }

    private let audioEngine = AVAudioEngine()
    private let audioSession: AVAudioSession
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    private let currentUser: () -> LoginUser?
    private let captureLock = NSLock()

    private var converter: AVAudioConverter?
    private var pcmData = Data()
    private var capturedFrameCount = 0
    private var audioLevelHandler: ((CGFloat) -> Void)?
    private var pendingPeakLevel: CGFloat = 0
    private var lastLevelEmitTime: TimeInterval = 0
    private var recognitionCompletion: ((Result<String, SpeechTranscriptionError>) -> Void)?
    private var uploadTask: URLSessionDataTask?
    private var interruptionObserver: NSObjectProtocol?
    private var routeChangeObserver: NSObjectProtocol?
    private var isTapInstalled = false
    private var isAudioSessionActive = false
    private var generation = 0

    init(
        api: RemoteAPIClient = .shared,
        auth: RemoteAuthenticating = RemoteAuthService.shared,
        audioSession: AVAudioSession = .sharedInstance(),
        currentUser: @escaping () -> LoginUser? = { LoginClient.shared.currentUser }
    ) {
        self.api = api
        self.auth = auth
        self.audioSession = audioSession
        self.currentUser = currentUser
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: audioSession,
            queue: .main
        ) { [weak self] notification in
            self?.handleAudioInterruption(notification)
        }
        routeChangeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: audioSession,
            queue: .main
        ) { [weak self] notification in
            self?.handleAudioRouteChange(notification)
        }
    }

    deinit {
        if let interruptionObserver = interruptionObserver {
            NotificationCenter.default.removeObserver(interruptionObserver)
        }
        if let routeChangeObserver = routeChangeObserver {
            NotificationCenter.default.removeObserver(routeChangeObserver)
        }
        cancel()
    }

    func prepare(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void) {
        guard currentUser() != nil else {
            completion(.failure(.authenticationRequired))
            return
        }
        guard RemoteConnectivity.shared.isAvailable else {
            completion(.failure(.recognizerUnavailable))
            return
        }
        authorizeMicrophone(completion: completion)
    }

    func start(
        partialResult: @escaping (String) -> Void,
        completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void
    ) throws {
        try start(partialResult: partialResult, audioLevel: { _ in }, completion: completion)
    }

    func start(
        partialResult: @escaping (String) -> Void,
        audioLevel: @escaping (CGFloat) -> Void,
        completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void
    ) throws {
        cancel()
        guard currentUser() != nil else {
            throw SpeechTranscriptionError.authenticationRequired
        }

        guard RemoteConnectivity.shared.isAvailable else {
            throw SpeechTranscriptionError.recognizerUnavailable
        }
        do {
            try audioSession.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
            isAudioSessionActive = true
        } catch {
            throw SpeechTranscriptionError.recordingFailed
        }

        let inputNode = audioEngine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0,
              let outputFormat = AVAudioFormat(
                commonFormat: .pcmFormatInt16,
                sampleRate: Double(PCM16WAVEncoder.sampleRate),
                channels: AVAudioChannelCount(PCM16WAVEncoder.channelCount),
                interleaved: true
              ),
              let converter = AVAudioConverter(from: inputFormat, to: outputFormat) else {
            deactivateAudioSession()
            throw SpeechTranscriptionError.audioInputUnavailable
        }

        captureLock.lock()
        pcmData.removeAll(keepingCapacity: true)
        capturedFrameCount = 0
        audioLevelHandler = audioLevel
        pendingPeakLevel = 0
        lastLevelEmitTime = 0
        captureLock.unlock()
        self.converter = converter
        recognitionCompletion = completion
        let inputPort = audioSession.currentRoute.inputs.first?.portType.rawValue ?? "none"
        os_log(
            "Voice audio capture configured for online ASR; input_sample_rate=%{public}.0f channels=%{public}u input=%{public}@",
            log: AppLog.speech,
            type: .info,
            inputFormat.sampleRate,
            inputFormat.channelCount,
            inputPort
        )

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            self?.appendConvertedAudio(buffer, outputFormat: outputFormat)
        }
        isTapInstalled = true
        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            cleanupCapture()
            recognitionCompletion = nil
            throw SpeechTranscriptionError.recordingFailed
        }
    }

    func finish() {
        guard recognitionCompletion != nil else { return }
        stopAudioCapture()
        deactivateAudioSession()
        guard RemoteConnectivity.shared.isAvailable else {
            resolve(.failure(.recognizerUnavailable))
            return
        }

        captureLock.lock()
        let capturedPCM = pcmData
        let frameCount = capturedFrameCount
        captureLock.unlock()
        guard let wavData = PCM16WAVEncoder.encode(pcmData: capturedPCM) else {
            resolve(.failure(.noSpeechDetected))
            return
        }
        guard let user = currentUser() else {
            resolve(.failure(.authenticationRequired))
            return
        }

        generation += 1
        let requestGeneration = generation
        let ownerKey = RemoteAuthService.ownerKey(for: user)
        os_log(
            "Online voice transcription upload preparing; frames=%{public}d wav_bytes=%{public}d",
            log: AppLog.speech,
            type: .info,
            frameCount,
            wavData.count
        )
        auth.accessToken(for: user) { [weak self] tokenResult in
            guard let self = self,
                  self.generation == requestGeneration,
                  self.recognitionCompletion != nil,
                  self.currentUser().map(RemoteAuthService.ownerKey(for:)) == ownerKey else { return }
            switch tokenResult {
            case .failure(let error):
                os_log("Voice token lookup failed; error_type=%{public}@", log: AppLog.speech,
                       type: .error, String(describing: type(of: error)))
                let failure = (error as? RemoteAPIError).map(Self.map) ?? .recognizerUnavailable
                self.resolve(.failure(failure))
            case .success(let token):
                self.uploadTask = self.api.postMultipart(
                    path: "/api/mobile/asr/recognize",
                    fieldName: "file",
                    fileName: "recording.wav",
                    mimeType: "audio/wav",
                    fileData: wavData,
                    accessToken: token,
                    timeout: Limit.requestTimeout
                ) { [weak self] (result: Result<MobileAsrRecognizeResponse, RemoteAPIError>) in
                    guard let self = self,
                          self.generation == requestGeneration,
                          self.recognitionCompletion != nil,
                          self.currentUser().map(RemoteAuthService.ownerKey(for:)) == ownerKey else { return }
                    switch result {
                    case .success(let response):
                        self.resolve(.success(response.text))
                    case .failure(let error):
                        self.resolve(.failure(Self.map(error)))
                    }
                }
            }
        }
    }

    func cancel() {
        generation += 1
        recognitionCompletion = nil
        uploadTask?.cancel()
        uploadTask = nil
        cleanupCapture()
    }

    private func appendConvertedAudio(_ inputBuffer: AVAudioPCMBuffer, outputFormat: AVAudioFormat) {
        guard let converter = converter else { return }
        let ratio = outputFormat.sampleRate / inputBuffer.format.sampleRate
        let capacity = AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 1
        guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
        var didProvideInput = false
        var conversionError: NSError?
        let status = converter.convert(to: outputBuffer, error: &conversionError) { _, inputStatus in
            if didProvideInput {
                inputStatus.pointee = .noDataNow
                return nil
            }
            didProvideInput = true
            inputStatus.pointee = .haveData
            return inputBuffer
        }
        guard conversionError == nil,
              status == .haveData || status == .inputRanDry,
              outputBuffer.frameLength > 0 else { return }

        let audioBuffer = outputBuffer.audioBufferList.pointee.mBuffers
        guard let bytes = audioBuffer.mData else { return }
        let availableFrames = Int(outputBuffer.frameLength)
        let samples = bytes.assumingMemoryBound(to: Int16.self)
        let level = VoiceAudioLevelMetering.normalizedLevel(pcmInt16Samples: samples, frameCount: availableFrames)
        let now = ProcessInfo.processInfo.systemUptime
        var levelToEmit: (CGFloat, (CGFloat) -> Void)?
        captureLock.lock()
        let remainingFrames = max(0, PCM16WAVEncoder.maximumFrames - capturedFrameCount)
        let framesToAppend = min(availableFrames, remainingFrames)
        if framesToAppend > 0 {
            pcmData.append(bytes.assumingMemoryBound(to: UInt8.self),
                           count: framesToAppend * MemoryLayout<Int16>.size)
            capturedFrameCount += framesToAppend
        }
        if level > pendingPeakLevel {
            pendingPeakLevel = level
        }
        if let handler = audioLevelHandler, now - lastLevelEmitTime >= 0.05 {
            levelToEmit = (pendingPeakLevel, handler)
            pendingPeakLevel = 0
            lastLevelEmitTime = now
        }
        captureLock.unlock()
        if let (peak, handler) = levelToEmit {
            handler(peak)
        }
    }

    private func resolve(_ result: Result<String, SpeechTranscriptionError>) {
        let completion = recognitionCompletion
        recognitionCompletion = nil
        uploadTask = nil
        cleanupCapture()
        completion?(result)
    }

    private static func map(_ error: RemoteAPIError) -> SpeechTranscriptionError {
        switch error {
        case .server(let status, let code, _, _)
            where status == 401 || [401, 40100, 40101].contains(code):
            return .authenticationRequired
        case .server(let status, let code, _, _) where status == 403 || code == 40302:
            return .accountUnavailable
        case .server(_, 41404, _, _):
            return .quotaExceeded
        case .server(_, let code, _, _) where [41401, 41402, 41403].contains(code):
            return .invalidAudio
        case .server(_, 41407, _, _):
            return .noSpeechDetected
        default:
            return .recognizerUnavailable
        }
    }

    private func authorizeMicrophone(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void) {
        switch audioSession.recordPermission {
        case .granted:
            completion(.success(()))
        case .undetermined:
            audioSession.requestRecordPermission { granted in
                completion(granted ? .success(()) : .failure(.microphonePermissionDenied))
            }
        case .denied:
            completion(.failure(.microphonePermissionDenied))
        @unknown default:
            completion(.failure(.microphonePermissionDenied))
        }
    }

    private func cleanupCapture() {
        stopAudioCapture()
        converter = nil
        captureLock.lock()
        pcmData.removeAll(keepingCapacity: false)
        capturedFrameCount = 0
        captureLock.unlock()
        deactivateAudioSession()
    }

    private func stopAudioCapture() {
        if audioEngine.isRunning { audioEngine.stop() }
        if isTapInstalled {
            audioEngine.inputNode.removeTap(onBus: 0)
            isTapInstalled = false
        }
        captureLock.lock()
        audioLevelHandler = nil
        pendingPeakLevel = 0
        lastLevelEmitTime = 0
        captureLock.unlock()
    }

    private func deactivateAudioSession() {
        guard isAudioSessionActive else { return }
        do {
            try audioSession.setActive(false, options: .notifyOthersOnDeactivation)
            isAudioSessionActive = false
        } catch {
            os_log("Failed to deactivate voice audio session", log: AppLog.speech, type: .error)
        }
    }

    private func handleAudioInterruption(_ notification: Notification) {
        guard let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: rawType) == .began,
              audioEngine.isRunning else { return }
        resolve(.failure(.interrupted))
    }

    private func handleAudioRouteChange(_ notification: Notification) {
        guard let rawReason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: rawReason) == .oldDeviceUnavailable,
              audioEngine.isRunning else { return }
        os_log("Voice audio input route became unavailable", log: AppLog.speech, type: .error)
        resolve(.failure(.interrupted))
    }
}
