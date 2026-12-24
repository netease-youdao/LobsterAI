import CryptoKit
import Combine
import Foundation

struct CloudAvailability: Decodable {
    let available: Bool
    let reason: String?

    var permitsCreateAttempt: Bool { available || reason == "STORAGE_NOT_READY" }
}

struct CloudCapabilities: Decodable {
    struct Features: Decodable { let turnSelection, fileUpload, inputAttachmentHistory, activityTaskList, mainAgent, turnCredits, uploadTargetPolicy, activityNotifications: Bool?; var imageGeneration, scheduledTasks: Bool? }
    var schedulePolicy: CloudSchedulePolicy?
    var supportsScheduleAgent: Bool {
        features.scheduledTasks == true && schedulePolicy?.supportsAgentTools == true
    }

    func scheduleTimeZone(_ zone: TimeZone = .current) -> String? {
        guard supportsScheduleAgent else { return nil }
        if zone.identifier == "GMT" || zone.identifier == "UTC" { return "UTC" }
        // Never send an offset-only identifier the server cannot schedule against.
        return zone.identifier.contains("/") ? zone.identifier : nil
    }
    var errorContractVersions: [Int]?
    var messageProjectionVersions: [Int]?
    let protocolVersions: [Int]
    let catalogVersion: String?
    let environmentId: String
    let admission: CloudAvailability
    let features: Features
    struct Limits: Decodable {
        var runBudgetSeconds: Int?
        let maxInputFiles: Int?
        let maxFileBytes, maxInputBytes: String?
    }
    let limits: Limits?
}

struct CloudCatalog: Decodable {
    struct Model: Decodable, Equatable {
        let modelRef: String
        let version: String
        let displayName: String

        var resolvedModelLabel: String?
        var presetId: String?
        func replyLabel(legacy: String?) -> String {
            let resolved = resolvedModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
            if presetId != nil {
                guard let resolved, !resolved.isEmpty else { return displayName }
                return displayName + "（" + resolved + "）"
            }
            return resolved.flatMap { $0.isEmpty ? nil : $0 } ?? legacy ?? displayName
        }
        var costMultiplier: Decimal?

        func matchingSelection(in models: [Model]) -> Model? {
            models.first { $0.modelRef == modelRef && $0.version == version }
        }
    }
    struct Skill: Codable, Hashable {
        let id: String
        let version: String
    }
    struct InputPolicy: Decodable {
        let maxInputFiles: Int
        let maxFileBytes, maxInputBytes: String
        var fileTypes: [RemoteFilePolicyType]?

        func validate(name: String, bytes: Int64) throws {
            guard var limit = Int64(maxFileBytes) else { throw CloudFileError.limitExceeded }
            if let fileTypes {
                let ext = (name as NSString).pathExtension.lowercased()
                guard let rule = fileTypes.first(where: { $0.inputAllowed && $0.extensions.contains(ext) }) else {
                    throw RemoteSessionServiceError.fileTypeNotAllowed
                }
                guard let categoryLimit = Int64(rule.maxFileBytes) else { throw CloudFileError.limitExceeded }
                limit = min(limit, categoryLimit)
            }
            if bytes > limit { throw CloudFileError.fileTooLarge(name, limit) }
        }
    }

    struct UnavailablePreset: Decodable, Identifiable {
        let presetId, displayName, reason: String
        var id: String { presetId }
    }

    enum PickerEntry: Identifiable {
        case available(Model), unavailable(UnavailablePreset)

        var id: String {
            switch self {
            case .available(let model): return model.modelRef
            case .unavailable(let preset): return "unavailable/" + preset.id
            }
        }

        static func ordered(_ models: [Model], unavailable: [UnavailablePreset]) -> [Self] {
            let availableIDs = Set(models.compactMap(\.presetId))
            let missing = unavailable.filter { !availableIDs.contains($0.id) }
            var entries: [Self] = []
            for id in ["balanced", "ultimate"] {
                entries += models.filter { $0.presetId == id }.map(Self.available)
                entries += missing.filter { $0.id == id }.map(Self.unavailable)
            }
            entries += missing.filter { !["balanced", "ultimate"].contains($0.id) }.map(Self.unavailable)
            return entries + models.filter { !["balanced", "ultimate"].contains($0.presetId ?? "") }.map(Self.available)
        }
    }

    struct ImageGeneration: Decodable { let available: Bool }

    struct Mode: Decodable {
        var imageGeneration: ImageGeneration?
        var unavailablePresets: [UnavailablePreset]?
        let executionMode: String
        let availability: CloudAvailability?
        let models: [Model]
        let defaultModelRef: String?
        var initialModel: Model? {
            models.first { $0.modelRef == defaultModelRef }
                ?? (models.contains { $0.presetId != nil } || models.count == 1 ? models.first : nil)
        }
        let selectableSkills: [Skill]?
        let inputPolicy: InputPolicy?
    }
    let catalogVersion: String
    var defaultExecutionMode: String?
    let executionModes: [Mode]

    var standard: Mode? { executionModes.first { $0.executionMode == "standard" } }
    var defaultMode: String { defaultExecutionMode == "file_processing" ? "file_processing" : "standard" }
}

struct CloudTaskSummary: Codable, Identifiable {
    let id: String
    let title: String
    let version: String
    let canContinue: Bool
    struct Activity: Codable {
        let status: String
        let phase: String?
        var runId: String?

        var isTerminal: Bool { ["succeeded", "failed", "cancelled"].contains(status.lowercased()) }

        var needsAttention: Bool {
            ["waiting_user", "waiting_approval", "waiting_local", "waiting_input"].contains(status.lowercased())
        }

        var isRunning: Bool {
            ["preparing", "queued", "starting", "running", "cancelling", "reconciling", "persisting"].contains(status.lowercased())
        }
    }
    struct Profile: Codable { let name: String? }
    var agentProfile: Profile?
    var recoveryState: String?
    var run: Activity?
    var latestRunId: String?
    var runWasOmitted = false
    var updatedAt: String?
    var latestMessagePreview: String?
    var preview: String?
    var scheduledOrigin: Bool?

    // Older servers mark automatic and manual schedule launches only on the first run.
    fileprivate static func isScheduledRun(_ id: String?) -> Bool {
        id?.hasPrefix("run_sch_") == true
    }

    var isScheduledTask: Bool {
        scheduledOrigin ?? (Self.isScheduledRun(latestRunId) || Self.isScheduledRun(run?.runId))
    }

    var recoveryAllowsFollowup: Bool {
        canContinue && (recoveryState == nil || recoveryState == "ready")
    }

    var allowsComposingPreview: Bool {
        let isActiveRun = run.map {
            !["succeeded", "failed", "cancelled"].contains($0.status.lowercased())
        } ?? false
        return recoveryAllowsFollowup || isActiveRun
    }

    var historyPreview: String {
        let latest = latestMessagePreview?.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = (latest?.isEmpty == false ? latest : preview)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text == title.trimmingCharacters(in: .whitespacesAndNewlines) ? "" : text
    }
}

extension CloudTaskSummary {
    private enum CodingKeys: String, CodingKey {
        case id, title, version, canContinue, agentProfile, recoveryState, run, latestRunId, updatedAt, latestMessagePreview, preview
        case isScheduledTask
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        id = try fields.decode(String.self, forKey: .id)
        title = try fields.decode(String.self, forKey: .title)
        version = try fields.decode(String.self, forKey: .version)
        canContinue = try fields.decode(Bool.self, forKey: .canContinue)
        agentProfile = try fields.decodeIfPresent(Profile.self, forKey: .agentProfile)
        recoveryState = try fields.decodeIfPresent(String.self, forKey: .recoveryState)
        run = try fields.decodeIfPresent(Activity.self, forKey: .run)
        runWasOmitted = !fields.contains(.run)
        latestRunId = try fields.decodeIfPresent(String.self, forKey: .latestRunId)
        scheduledOrigin = try fields.decodeIfPresent(Bool.self, forKey: .isScheduledTask)
        updatedAt = try fields.decodeIfPresent(String.self, forKey: .updatedAt)
        latestMessagePreview = try fields.decodeIfPresent(String.self, forKey: .latestMessagePreview)
        preview = try fields.decodeIfPresent(String.self, forKey: .preview)
    }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        try fields.encode(id, forKey: .id)
        try fields.encode(title, forKey: .title)
        try fields.encode(version, forKey: .version)
        try fields.encode(canContinue, forKey: .canContinue)
        try fields.encodeIfPresent(agentProfile, forKey: .agentProfile)
        try fields.encodeIfPresent(recoveryState, forKey: .recoveryState)
        if run != nil || !runWasOmitted { try fields.encode(run, forKey: .run) }
        try fields.encodeIfPresent(latestRunId, forKey: .latestRunId)
        try fields.encodeIfPresent(scheduledOrigin, forKey: .isScheduledTask)
        try fields.encodeIfPresent(updatedAt, forKey: .updatedAt)
        try fields.encodeIfPresent(latestMessagePreview, forKey: .latestMessagePreview)
        try fields.encodeIfPresent(preview, forKey: .preview)
    }

    func reconciled(with known: Self?) -> Self {
        guard let known, known.id == id else { return self }
        let knownIsNewer = RemoteDecimalString.compare(known.version, version) == .orderedDescending
        var row = knownIsNewer ? known : self
        let other = knownIsNewer ? self : known
        row.scheduledOrigin = row.scheduledOrigin ?? other.scheduledOrigin
        if row.scheduledOrigin == nil, other.isScheduledTask { row.scheduledOrigin = true }
        if let terminal = other.run, terminal.isTerminal, let runID = terminal.runId,
           runID == (row.run?.runId ?? row.latestRunId),
           row.runWasOmitted || row.run?.isTerminal == false {
            row.run = terminal
            row.runWasOmitted = false
        }
        return row
    }
}

struct CloudTaskList: Decodable, TaskHistoryPage {
    let items: [CloudTaskSummary]
    let nextCursor: String?
}

struct CloudTaskSnapshot: Decodable {
    func listSummary(keeping row: CloudTaskSummary?) -> CloudTaskSummary {
        var summary = task
        let known = row?.id == task.id ? row : nil
        summary.scheduledOrigin = task.scheduledOrigin ?? known?.scheduledOrigin
        if summary.scheduledOrigin == nil,
           task.isScheduledTask || known?.isScheduledTask == true
           || messages.items.contains(where: { CloudTaskSummary.isScheduledRun($0.runId) }) {
            summary.scheduledOrigin = true
        }
        summary.run = run.map { .init(status: $0.status, phase: $0.phase, runId: $0.id) }
        summary.runWasOmitted = false
        summary.preview = summary.preview ?? row?.preview
        summary.latestMessagePreview = summary.latestMessagePreview ?? row?.latestMessagePreview
        summary.agentProfile = summary.agentProfile ?? row?.agentProfile
        summary.updatedAt = summary.updatedAt ?? row?.updatedAt
        return summary
    }

    var canSendFollowup: Bool { run?.isTerminal == true && task.recoveryAllowsFollowup }
    static func distinctArtifactVersions(_ items: [Item]) -> [Item] {
        var seen = Set<String>()
        return items.filter { seen.insert($0.artifactVersionID).inserted }
    }

    var allowsComposing: Bool { canSendFollowup || run?.isTerminal == false }

    var historyOnlyMessage: String? {
        guard run?.isTerminal != false, !task.canContinue else { return nil }
        switch run?.reason {
        case "QUEUE_TIMEOUT": return L10n.text("cloud.turn.queueTimeout")
        case "CHECKPOINT_LIMIT_EXCEEDED": return L10n.text("cloud.turn.historyLimit")
        default: return task.recoveryState == "unavailable" ? L10n.text("cloud.turn.historyOnly") : nil
        }
    }

    struct Run: Decodable {
        let id: String
        let status: String
        let version: String
        struct Selection: Decodable { let model: CloudCatalog.Model? }
        var selection: Selection?
        var reason, taskId, phase, attemptId, createdAt: String?
        var startedAt, finishedAt, completedAt, endedAt, updatedAt: String?
        var budgetSeconds: Int?
        var displayFailure: CloudFailure? {
            if status == "failed" && (reason == "RUN_BUDGET_EXCEEDED" || error?.code == "RUN_BUDGET_EXCEEDED") {
                return CloudFailure(code: "RUN_BUDGET_EXCEEDED", message: L10n.text("cloud.turn.budgetExceeded"), businessCode: error?.businessCode)
            }
            if let error { return error }
            if status == "failed" {
                switch reason {
                case "EXTERNAL_RESULT_UNCONFIRMED":
                    return CloudFailure(code: "EXTERNAL_RESULT_UNCONFIRMED", message: L10n.text("cloud.turn.externalResultUnconfirmed"), businessCode: nil)
                case "TOOL_OUTCOME_UNKNOWN":
                    return CloudFailure(code: "TOOL_OUTCOME_UNKNOWN", message: L10n.text("cloud.turn.toolOutcomeUnknown"), businessCode: nil)
                default:
                    break
                }
            }
            return nil
        }
        var error: CloudFailure?
        var queueInfo: QueueInfo?
        var recovery: Recovery?
        var turnUsage: CloudTurnUsage?

        struct Recovery: Decodable, Equatable {
            struct CheckError: Decodable, Equatable {
                let code: String
                let message: String?
            }

            let state: String?
            let reason: String?
            let since: String?
            let deadlineAt: String?
            let effectCheckUntil: String?
            let checkError: CheckError?
            let completedSteps: String?
            let lastProgressAt: String?
            let nextCheckAt: String?
            let actions: [String]?

            private enum CodingKeys: String, CodingKey {
                case state, reason, since, deadlineAt, effectCheckUntil, checkError
                case completedSteps, lastProgressAt, nextCheckAt, actions
            }

            init(from decoder: Decoder) throws {
                let fields = try? decoder.container(keyedBy: CodingKeys.self)
                state = try? fields?.decodeIfPresent(String.self, forKey: .state)
                reason = try? fields?.decodeIfPresent(String.self, forKey: .reason)
                since = try? fields?.decodeIfPresent(String.self, forKey: .since)
                deadlineAt = try? fields?.decodeIfPresent(String.self, forKey: .deadlineAt)
                effectCheckUntil = try? fields?.decodeIfPresent(String.self, forKey: .effectCheckUntil)
                checkError = try? fields?.decodeIfPresent(CheckError.self, forKey: .checkError)
                completedSteps = try? fields?.decodeIfPresent(String.self, forKey: .completedSteps)
                lastProgressAt = try? fields?.decodeIfPresent(String.self, forKey: .lastProgressAt)
                nextCheckAt = try? fields?.decodeIfPresent(String.self, forKey: .nextCheckAt)
                actions = try? fields?.decodeIfPresent([String].self, forKey: .actions)
            }

            var isDependencyUnavailable: Bool {
                checkError?.code == "RECOVERY_DEPENDENCY_UNAVAILABLE"
            }

            var effectCheckUntilDate: Date? {
                effectCheckUntil.flatMap(RemoteISO8601.date(from:))
            }

            func detailHint(now: Date = Date()) -> String? {
                if isDependencyUnavailable {
                    if let message = checkError?.message?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty {
                        return message
                    }
                    return L10n.text("cloud.run.reconcilingDependencyUnavailable")
                }
                if let until = effectCheckUntilDate {
                    let remaining = until.timeIntervalSince(now)
                    if remaining > 0 {
                        let minutes = max(1, Int(ceil(remaining / 60)))
                        return L10n.text("cloud.run.reconcilingBounded", minutes)
                    }
                }
                return nil
            }
        }

        struct QueueInfo: Decodable {
            let reason: String?
            let aheadInScope: Int?

            private enum CodingKeys: String, CodingKey { case reason, aheadInScope }

            // A malformed display hint must not prevent the conversation from opening.
            init(from decoder: Decoder) throws {
                let fields = try? decoder.container(keyedBy: CodingKeys.self)
                reason = try? fields?.decode(String.self, forKey: .reason)
                aheadInScope = try? fields?.decode(Int.self, forKey: .aheadInScope)
            }

            var label: String {
                switch reason {
                case "SANDBOX_STARTING": return L10n.text("cloud.queue.starting")
                case "SANDBOX_RECOVERING": return L10n.text("cloud.queue.recovering")
                default: break
                }

                if let aheadInScope, aheadInScope > 0 {
                    return aheadInScope == 1 ? L10n.text("cloud.queue.oneAhead") : L10n.text("cloud.queue.ahead", aheadInScope)
                }
                switch reason {
                case "CONCURRENCY_LIMIT", "SANDBOX_IN_USE": return L10n.text("cloud.queue.otherTasks")
                case "SANDBOX_RESOURCE_LIMIT": return L10n.text("cloud.queue.busy")
                default: return L10n.text("cloud.run.queued")
                }
            }
        }

        private enum CodingKeys: String, CodingKey {
            case id, status, version, selection, reason, taskId, phase, attemptId, createdAt
            case startedAt, finishedAt, completedAt, endedAt, updatedAt, budgetSeconds
            case error, queueInfo, recovery, turnUsage
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            status = try c.decode(String.self, forKey: .status)
            version = try c.decode(String.self, forKey: .version)
            selection = try? c.decodeIfPresent(Selection.self, forKey: .selection)
            reason = try? c.decodeIfPresent(String.self, forKey: .reason)
            taskId = try? c.decodeIfPresent(String.self, forKey: .taskId)
            phase = try? c.decodeIfPresent(String.self, forKey: .phase)
            attemptId = try? c.decodeIfPresent(String.self, forKey: .attemptId)
            createdAt = try? c.decodeIfPresent(String.self, forKey: .createdAt)
            startedAt = try? c.decodeIfPresent(String.self, forKey: .startedAt)
            finishedAt = try? c.decodeIfPresent(String.self, forKey: .finishedAt)
            completedAt = try? c.decodeIfPresent(String.self, forKey: .completedAt)
            endedAt = try? c.decodeIfPresent(String.self, forKey: .endedAt)
            updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
            budgetSeconds = try? c.decodeIfPresent(Int.self, forKey: .budgetSeconds)
            error = try? c.decodeIfPresent(CloudFailure.self, forKey: .error)
            queueInfo = try? c.decodeIfPresent(QueueInfo.self, forKey: .queueInfo)
            recovery = try? c.decodeIfPresent(Recovery.self, forKey: .recovery)
            turnUsage = (try? c.decodeIfPresent(CloudTurnUsage.self, forKey: .turnUsage))?.validated
        }

        var isTerminal: Bool { ["succeeded", "failed", "cancelled"].contains(status) }
    }

    struct Item: Decodable {
        struct Option: Decodable { let id: String; let label, description: String? }
        struct InputPolicy: Decodable { let allowText, multiple: Bool? }
        let options: [Option]?
        let inputPolicy: InputPolicy?
        let expiresAt: String?
        var isAnswerable: Bool {
            status == "pending" && expiresAt.flatMap(RemoteISO8601.date(from:)).map { $0 > Date() } == true
        }
        struct ContentRef: Decodable {
            let url, sizeBytes, sha256: String
            var version, format: String?

            func toolURL(task: String, run: String, call: String, revision: String, part: String) -> URLComponents? {
                guard [task, run, call].allSatisfy(CloudWorkspace.validID), ["input", "output"].contains(part),
                      UInt64(revision) != nil, version == revision, format == "text",
                      let count = Int(sizeBytes), (1...(16 * 1024 * 1024)).contains(count),
                      let components = URLComponents(string: url),
                      url == "/api/cloud/v1/tasks/\(task)/runs/\(run)/tools/\(call)/\(part)/content?revision=\(revision)"
                else { return nil }
                return components
            }
            func verifiedText(_ data: Data) -> String? {
                guard data.count == Int(sizeBytes), CloudWorkspace.digest(data) == sha256 else { return nil }
                return String(data: data, encoding: .utf8)
            }
        }
        let contentRef: ContentRef?
        let assets: [CloudInput.Asset]?
        var revision: String?
        var runId, firstSeq, createdAt: String?
        var startedAt, finishedAt, updatedAt: String?
        struct Block: Decodable {
            var blockId, displayKind, toolCallId: String?
            var contentRef: ContentRef?
            let id: String?
            let type: String?
            var text: String?

            init(id: String? = nil, type: String? = nil, text: String? = nil) {
                self.id = id
                self.type = type
                self.text = text
            }
        }
        var text: String?
        var mediaOperationId: String?
        var schedule: ScheduleAgentEnvelope?
        var modelLabel: String?
        let role, name, summary, status, fileName, prompt, outcome: String?
        let previewMode: String?
        let inputSummary, outputSummary, reason: String?

        var toolInputText: String? { blocks?.first { $0.type == "tool_input" }?.text ?? inputSummary }
        var toolOutputText: String? { blocks?.first { $0.type == "tool_output" }?.text ?? outputSummary }

        var isExecutingTool: Bool { status == "running" && outcome == nil }

        let assetId, sha256, sizeBytes, mimeType: String?
        var artifactVersionID: String { (artifactId ?? assetId ?? "") + "/" + (version ?? "") }
        var blocks: [Block]?
        let messageId, questionId, toolCallId, artifactId, version: String?
        var thinkingBlocks: [Block] {
            let thoughts = (blocks ?? []).filter {
                $0.type == "thinking" && $0.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            }
            return thoughts.contains { $0.displayKind == "summary" }
                ? thoughts.filter { $0.displayKind != "activity" } : thoughts
        }
        var displayText: String {
            if let text, !text.isEmpty { return text }
            if let blocks, !blocks.isEmpty {
                let nonThinking = blocks.filter { $0.type != "thinking" }
                if nonThinking.count != blocks.count {
                    return nonThinking.compactMap(\.text).joined(separator: "\n")
                }
                return blocks.compactMap(\.text).joined(separator: "\n")
            }
            return summary ?? prompt ?? fileName ?? name ?? ""
        }
    }

    struct Page: Decodable {
        let snapshotId: String
        let snapshotSeq: String
        var items: [Item]
        var beforeCursor, nextCursor: String?
        var cursor: String? { beforeCursor ?? nextCursor }
    }

    var messageProjectionVersion: Int?
    var projectionQuery: [URLQueryItem] {
        messageProjectionVersion.map { [URLQueryItem(name: "messageProjectionVersion", value: String($0))] } ?? []
    }
    let snapshotId: String
    let snapshotSeq: String
    let task: CloudTaskSummary
    var run: Run?
    var messages, tools, questions, artifacts: Page
}

struct CloudInput: Codable {
    struct Asset: Codable {
        let assetId, version, sha256: String
    }
    let text: String
    let assets: [Asset]
    let preferredSkills: [CloudCatalog.Skill]?
    var scheduleTimeZone: String?
}

struct CloudTurnRequest: Codable {
    struct Expert: Codable { let id, version: String }
    struct Model: Codable { let modelRef, version: String }
    let requestId: String
    let catalogVersion: String?
    var executionMode: String?
    let expert: Expert?
    let model: Model?
    let expectedVersion: String?
    let input: CloudInput
}

struct CloudPendingTurn: Codable {
    var supportsImageGeneration: Bool?
    let taskID: String?
    let request: CloudTurnRequest
    struct Receipt: Decodable {
        let requestId: String
        let task: CloudTaskSummary?
        let resourceState, taskId, runId: String?
        let inputMessageId: String?
        let run: CloudTaskSnapshot.Run?

        func matches(_ turn: CloudPendingTurn) -> Bool {
            guard requestId == turn.request.requestId else { return false }
            if resourceState == "deleted" {
                guard let taskId, let runId else { return false }
                return CloudWorkspace.validID(taskId) && CloudWorkspace.validID(runId)
                    && (turn.taskID == nil || turn.taskID == taskId)
            }
            guard let task, let run, let inputMessageId else { return false }
            return CloudWorkspace.validID(task.id) && CloudWorkspace.validID(run.id)
                && CloudWorkspace.validID(inputMessageId) && (run.taskId == nil || run.taskId == task.id)
                && (turn.taskID == nil || turn.taskID == task.id)
        }
    }
}

struct CloudSharingRequest: Identifiable {
    let id = UUID()
    let scope: String
    let onAllow: (() -> Void)?
}

/// Main-thread state owned by the application root. Cloud requests never register a desktop.
final class CloudWorkspace: ObservableObject {
    @Published private(set) var capabilities: CloudCapabilities?
    @Published private(set) var catalog: CloudCatalog?
    @Published private(set) var isCloud = false
    // Update the revision when the disclosed data categories or purposes change.
    static let sharingProviders = ["cloud.sharing.provider.deepseek", "cloud.sharing.provider.qwen", "cloud.sharing.provider.glm",
                                   "cloud.sharing.provider.kimi", "cloud.sharing.provider.minimax", "cloud.sharing.provider.doubao"]
    private var sharingKey: String? {
        preferenceKey.map { $0 + ".aiSharing.v1." + Self.sharingProviders.joined(separator: "|") }
    }
    @Published private(set) var sharingRequest: CloudSharingRequest?
    var permitsAISharing: Bool {
        sharingKey.map { UserDefaults.standard.object(forKey: $0) as? Bool == true } ?? false
    }

    func offerSharingOnEntry() {
        guard let key = sharingKey, sharingRequest == nil,
              UserDefaults.standard.object(forKey: key) == nil else { return }
        sharingRequest = CloudSharingRequest(scope: key, onAllow: nil)
    }

    func authorizeSharing(_ action: @escaping () -> Void) {
        guard let key = sharingKey else { return }
        if permitsAISharing { action(); return }
        guard sharingRequest == nil else { return }
        sharingRequest = CloudSharingRequest(scope: key, onAllow: action)
    }

    func resolveSharing(_ request: CloudSharingRequest, allow: Bool) {
        guard sharingRequest?.id == request.id, request.scope == sharingKey else { return }
        UserDefaults.standard.set(allow, forKey: request.scope)
        sharingRequest = nil
        if allow { request.onAllow?() }
    }

    enum Discovery { case loading, ready, offline, unavailable, unsupported, signIn }
    @Published private(set) var discovery = Discovery.loading

    // A same-account refresh may display the last catalog while writes await fresh data.
    var catalogPresentation: Discovery { catalog == nil ? discovery : .ready }

    @Published private(set) var creationMode = "standard"
    var creationOptions: CloudCatalog.Mode? { catalog?.executionModes.first { $0.executionMode == creationMode } }

    func selectCreationMode(_ mode: String) {
        guard !sending, !transferring, !hasPendingTurn, mode != creationMode,
              let option = catalog?.executionModes.first(where: { $0.executionMode == mode }) else { return }
        creationMode = mode
        model = model?.matchingSelection(in: option.models) ?? option.initialModel
        skills = skills.filter(Set(option.selectableSkills ?? []).contains)
    }

    var hasModelsToChoose: Bool {
        creationOptions?.models.isEmpty == false || creationOptions?.unavailablePresets?.isEmpty == false
    }

    var waitingForFreshCatalog: Bool {
        discovery == .loading || (catalog != nil && discovery != .ready)
    }

    var locationSubtitle: String {
        switch discovery {
        case .offline: return L10n.text("cloud.picker.offline")
        case .signIn: return L10n.text("cloud.picker.auth")
        case .unsupported: return L10n.text("cloud.location.unsupported")
        case .loading where capabilities == nil: return L10n.text("cloud.location.connecting")
        default:
            guard let capabilities else { return L10n.text("cloud.picker.service") }
            return L10n.text(capabilities.admission.available ? "cloud.target.subtitle" : "cloud.picker.historyAvailable")
        }
    }
    @Published private(set) var model: CloudCatalog.Model?
    @Published var skills: [CloudCatalog.Skill] = []

    @Published private(set) var tasks: [CloudTaskSummary] = []
    @Published private(set) var listCursor: String?
    @Published private(set) var listError: String?
    @Published private(set) var hasLoadedTasks = false
    @Published private(set) var listLoading = false
    @Published var openedTask: CloudTaskSummary? {
        didSet {
            if openedTask?.id != oldValue?.id {
                stopTaskStream()
                cancelPendingSharingAction()
            }
        }
    }
    @Published var showsTaskDetail = false {
        didSet { if showsTaskDetail != oldValue { cancelPendingSharingAction() } }
    }

    private func cancelPendingSharingAction() {
        if sharingRequest?.onAllow != nil { sharingRequest = nil }
    }
    @Published private(set) var snapshot: CloudTaskSnapshot? {
        didSet {
            if let snapshot {
                storeSnapshotCache(snapshot)
            }
        }
    }
    @Published private(set) var restoredCachedTaskID: String?
    private var snapshotCache: [String: CloudTaskSnapshot] = [:]
    private var snapshotCacheOrder: [String] = []
    private let snapshotCacheLimit = 12
    @Published private(set) var detailError: String?
    @Published private(set) var detailLoading = false
    @Published private(set) var isLoadingMessageHistory = false
    private var pagedSections = Set<String>()
    @Published private(set) var previousRuns: [String: CloudTaskSnapshot.Run] = [:]
    @Published private(set) var turnUsages: [String: CloudTurnUsage] = [:]
    private var turnUsageTaskMap: [String: String] = [:]
    private var inFlightTurnUsageRuns = Set<String>()
    private var turnUsageRetries: [String: DispatchWorkItem] = [:]
    private var turnUsageRetryAttempts: [String: Int] = [:]
    private var turnUsageGeneration: [String: UInt64] = [:]
    private let turnUsageRetryDelays: [TimeInterval] = [2, 5, 15]
    private var lastTerminalCheck = Date.distantPast
    private var lastReplayDiagnostic = Date.distantPast
    private var listGeneration = UUID()
    private var detailGeneration = UUID()

    struct CloudPreviewTarget: Equatable {
        var videoHistoryKey: String? = nil
        let url: URL
        let name: String
        let mimeType: String?
        let sizeBytes: Int64?
    }

    @Published var originalFiles: [String: [CloudTaskSnapshot.Item]] = [:]
    @Published var transferring = false
    var downloadInProgress = false
    var partialDownload: (route: String, hash: String, url: URL, isCachedStore: Bool)?
    @Published var previewFile: URL?
    @Published var previewTarget: CloudPreviewTarget?
    @Published var artifactDownloadStates: [String: RemoteArtifactTransferState] = [:]
    struct ThumbnailDownload {
        let id = UUID()
        var completions: [(Data?) -> Void]
    }
    var activeThumbnailDownloads: [String: ThumbnailDownload] = [:]
    let artifactStore: RemoteArtifactFileStore
    @Published var taskInputPolicy: CloudCatalog.InputPolicy?
    var optionsTaskID: String?
    var optionsVersion: String?
    var nextImageAvailable = false
    @Published var nextOptions: CloudNextOptions?
    var deleteChecks: [String: DispatchWorkItem] = [:]
    var uploadDrafts: [UUID: CloudUploadDraft] = [:]
    @Published var pendingControl: CloudControl?
    @Published var sending = false {
        didSet { if !sending { recoveringOperation = false } }
    }
    private var recoveringOperation = false
    var canSwitchLocation: Bool { (!sending || recoveringOperation) && !transferring }
    @Published private(set) var hasPendingTurn = false
    struct RejectedTurn {
        let taskID: String?
        let failure: CloudFailure
        let diagnosticID: String?
    }
    @Published var rejectedTurn: RejectedTurn?
    @Published var writeError: String?
    @Published private(set) var acceptedText: String?
    @Published private(set) var acceptedFollowup: String?
    @Published private(set) var freshlyCreatedTaskID: String?
    private(set) var identityGeneration = UUID()
    private(set) var appliedEventSeq: String?
    private let activityStream = CloudTaskStream(activityList: true)
    var activitySubscribed: Bool { activityStream.subscribed }
    private var activityDirty = false
    @Published private(set) var activityRevision: UInt64 = 0
    let taskRetired = PassthroughSubject<String, Never>()

    func stopActivityStream() {
        activityStream.stop()
        activityDirty = false
    }

    func maintainActivityStream() {
        guard capabilities?.features.activityNotifications == true else { stopActivityStream(); return }
        activityStream.onActivityChange = { [weak self] in self?.activityDirty = true; self?.activityRevision &+= 1 }
        activityStream.maintain(task: "", afterSeq: "", origin: AppConfiguration.apiBaseURL) { completion in
            self.authorized({ api, token, headers, reply in
                api.post(path: "/api/cloud/v1/connection-tickets", body: CloudTaskStream.TicketRequest(),
                         accessToken: token, additionalHeaders: headers, completion: reply)
            }, completion: completion)
        }
        if activityDirty && !listLoading {
            activityDirty = false
            loadTasks()
        }
    }

    private let taskStream: CloudTaskStream
    var isTaskStreamSubscribed: Bool { taskStream.subscribed }
    private var needsReplay = false
    private var eventReadID: UUID?
    private var bufferedStreamEvents: [UInt64: CloudChatEvents.Event] = [:]
    private let bufferedStreamEventLimit = 200
    private var lastSnapshotTriggerSeq: UInt64?

    private let auth: RemoteAuthenticating
    private let api: RemoteAPIClient
    private var generation = UUID()
    private var pending: URLSessionDataTask?
    private(set) var preferenceKey: String?
    private var user: LoginUser?
    var scheduleOwner: String? { user.map(RemoteAuthService.ownerKey) }
    private var manualDesktop = false

    init(auth: RemoteAuthenticating = RemoteAuthService.shared, client: RemoteAPIClient? = nil,
         taskStream: CloudTaskStream = CloudTaskStream(),
         artifactStore: RemoteArtifactFileStore = .shared) {
        self.taskStream = taskStream
        self.auth = auth
        self.artifactStore = artifactStore
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 20
        api = client ?? RemoteAPIClient(session: URLSession(configuration: config))
    }

    private func clearIdentity() {
        sharingRequest = nil
        identityGeneration = UUID()
        clearHistory()
        manualDesktop = false
        creationMode = "standard"
        preferenceKey = nil
        capabilities = nil
        catalog = nil
        model = nil
        skills = []
        isCloud = false
    }

    func configure(_ next: LoginUser?) {
        pending?.cancel()
        generation = UUID()
        clearIdentity()
        user = next
        discovery = .loading
        if next != nil { refresh() }
    }

    func refresh() {
        guard let user else { return }
        pending?.cancel()
        discovery = .loading
        let stamp = UUID()
        generation = stamp
        let revision = AppConfiguration.requestRevision
        var rediscoveredEnvironment = false
        func discover(refreshToken: Bool) {
            let receive: (Result<String, Error>) -> Void = { [weak self] result in
                guard let self, self.generation == stamp, revision == AppConfiguration.requestRevision else { return }
                let token: String
                switch result {
                case .success(let accessToken): token = accessToken
                case .failure(let error):
                    if (error as NSError).domain == NSURLErrorDomain {
                        self.discovery = .offline
                    } else {
                        self.catalog = nil
                        self.discovery = .signIn
                    }
                    return
                }
                if let environment = self.capabilities?.environmentId,
                   self.preferenceKey != Self.targetKey(token: token, environment: environment) {
                    self.clearIdentity()
                }
                func failure(_ error: RemoteAPIError) {
                    switch error {
                    case .transport, .server(408, _, _, _), .server(429, _, _, _), .server(500...599, _, _, _):
                        break
                    default:
                        self.catalog = nil
                        self.model = nil
                        self.skills = []
                    }
                    if error.isUnauthorized && !refreshToken { discover(refreshToken: true); return }
                    if case .server(let status, let code, _, let details) = error {
                        RemoteSyncDiagnostics.record("cloud_discovery_failure status=\(status) code=\(code) reason=\(DiagnosticLog.artifactField(details?.reason))")
                    }
                    switch error {
                    case .transport: self.discovery = .offline
                    case _ where error.isUnauthorized: self.discovery = .signIn
                    default: self.discovery = .unavailable
                    }
                }
                self.pending = self.api.get(path: "/api/cloud/v1/capabilities", accessToken: token) {
                    (result: Result<CloudCapabilities, RemoteAPIError>) in
                    guard self.generation == stamp, revision == AppConfiguration.requestRevision else { return }
                    switch result {
                    case .failure(let error):
                        if case .server(let status, _, _, _) = error, [404, 501].contains(status) {
                            self.catalog = nil
                            self.capabilities = nil
                            self.discovery = .unsupported
                            return
                        }
                        failure(error)
                    case .success(let value):
                        guard value.protocolVersions.contains(1), !value.environmentId.isEmpty else {
                            self.catalog = nil
                            self.capabilities = nil
                            self.discovery = .unsupported
                            return
                        }
                        let key = Self.targetKey(token: token, environment: value.environmentId)
                        let restoreTarget = self.capabilities == nil || self.preferenceKey != key
                        if self.preferenceKey != nil && self.preferenceKey != key {
                            self.clearIdentity()
                        }
                        self.preferenceKey = key
                        if self.manualDesktop, let key {
                            UserDefaults.standard.set("computer", forKey: key)
                        }
                        let usesMainAgent = value.features.mainAgent == true
                        self.capabilities = value
                        if self.supportsTurnCredits {
                            if self.showsTaskDetail {
                                self.refreshPendingTurnUsagesIfNeeded()
                            }
                        } else {
                            self.clearAllTurnUsages()
                        }
                        RemoteSyncDiagnostics.record("cloud_admission activity_notifications=\(value.features.activityNotifications == true) upload_target_policy=\(value.features.uploadTargetPolicy == true) error_contract_v2=\(value.errorContractVersions?.contains(2) == true) main_agent=\(value.features.mainAgent.map(String.init) ?? "absent") turn_credits=\(value.features.turnCredits.map(String.init) ?? "absent") environment=\(DiagnosticLog.artifactField(value.environmentId)) has_catalog_version=\(value.catalogVersion != nil) available=\(value.admission.available) reason=\(DiagnosticLog.artifactField(value.admission.reason))")
                        if let url = try? self.journalURL() {
                            self.pendingControl = (try? Data(contentsOf: url.appendingPathExtension("command"))).flatMap { try? JSONDecoder().decode(CloudControl.self, from: $0) }
                            self.hasPendingTurn = FileManager.default.fileExists(atPath: url.path)
                            self.restoreJournalFiles(journal: url)
                        }
                        let remembered = key.flatMap { UserDefaults.standard.string(forKey: $0) }
                        if restoreTarget {
                            let prefersCloud = remembered == "cloud" || (remembered == nil && value.admission.permitsCreateAttempt)
                            self.isCloud = !self.manualDesktop && (prefersCloud || (remembered == nil && self.hasPendingTurn))
                            if self.isCloud && self.pendingControl?.kind == .delete {
                                self.resolveControl(replayIfMissing: false)
                            }
                        }
                        guard usesMainAgent else {
                            self.catalog = nil
                            self.model = nil
                            self.skills = []
                            self.discovery = .unavailable
                            return
                        }
                        self.pending = self.api.get(path: "/api/cloud/v1/main-agent", accessToken: token,
                            additionalHeaders: ["X-Cloud-Environment-Id": value.environmentId]) {
                            (result: Result<CloudCatalog, RemoteAPIError>) in
                            guard self.generation == stamp, revision == AppConfiguration.requestRevision else { return }
                            switch result {
                            case .success(let directory):
                                self.apply(directory)
                                self.discovery = .ready
                            case .failure(let error):
                                if case .server(410, 48017, _, _) = error, !rediscoveredEnvironment {
                                    self.catalog = nil
                                    self.model = nil
                                    self.skills = []
                                    rediscoveredEnvironment = true
                                    discover(refreshToken: false)
                                    return
                                }
                                failure(error)
                            }
                        }
                    }
                }
            }
            if refreshToken { auth.refreshAccessToken(for: user, completion: receive) }
            else { auth.accessToken(for: user, completion: receive) }
        }
        discover(refreshToken: false)
    }

    // Claims partition local UI preferences only. The service authorizes every request.
    private static func targetKey(token: String, environment: String) -> String? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var encoded = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
        guard let bytes = Data(base64Encoded: encoded),
              let claims = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              let subject = claims["sub"] as? String else { return nil }
        let mode = claims["accountMode"] as? String ?? "personal"
        var scope = mode
        if mode == "enterprise" {
            guard let id = claims["enterpriseId"] else { return nil }
            scope += ".\(id)"
        }
        return ["cloudTarget", AppConfiguration.apiBaseURL.absoluteString, environment, subject, scope].joined(separator: "|")
    }

    func selectCloud(_ cloud: Bool) {
        guard !cloud || capabilities != nil else { return }
        guard canSwitchLocation else { return }
        if !cloud { stopTaskStream() }
        if isCloud != cloud {
            AppAnalytics.record(.device, [.operation: "switch_location", .outcome: cloud ? "cloud" : "computer"])
        }
        if !cloud { sharingRequest = nil }
        manualDesktop = !cloud
        isCloud = cloud
        if let preferenceKey { UserDefaults.standard.set(cloud ? "cloud" : "computer", forKey: preferenceKey) }
        if cloud { loadTasks() }
    }

    private func apply(_ directory: CloudCatalog) {
        if catalog == nil { creationMode = directory.defaultMode }
        let options = directory.executionModes.first { $0.executionMode == creationMode }
        if creationOptions?.models.isEmpty != false {
            model = options?.initialModel
        } else if let previous = model {
            model = options?.models.first { $0.modelRef == previous.modelRef && $0.version == previous.version }
        }
        skills = skills.filter(Set(options?.selectableSkills ?? []).contains)
        catalog = directory
        RemoteSyncDiagnostics.record("cloud_main_agent mode=\(creationMode) models=\(options?.models.count ?? 0) available=\(options?.availability?.available == true)")
    }

    private func clearHistory() {
        rejectedTurn = nil
        stopActivityStream()
        stopTaskStream()
        pagedSections.removeAll()
        previousRuns.removeAll()
        clearAllTurnUsages()
        deleteChecks.values.forEach { $0.cancel() }
        deleteChecks.removeAll()
        uploadDrafts.removeAll()
        listGeneration = UUID()
        detailGeneration = UUID()
        eventReadID = nil
        originalFiles = [:]
        artifactDownloadStates = [:]
        activeThumbnailDownloads.removeAll()
        transferring = false
        clearPreview()
        pendingControl = nil
        nextOptions = nil
        taskInputPolicy = nil
        optionsVersion = nil
        optionsTaskID = nil
        sending = false
        hasPendingTurn = false
        writeError = nil
        acceptedText = nil
        acceptedFollowup = nil
        freshlyCreatedTaskID = nil
        openedTask = nil
        showsTaskDetail = false
        snapshot = nil
        restoredCachedTaskID = nil
        snapshotCache.removeAll()
        snapshotCacheOrder.removeAll()
        tasks = []
        hasLoadedTasks = false
        listCursor = nil
        listError = nil
        detailError = nil
        listLoading = false
        detailLoading = false
        isLoadingMessageHistory = false
    }

    func authorized<Value>(_ perform: @escaping (RemoteAPIClient, String, [String: String],
        @escaping (Result<Value, RemoteAPIError>) -> Void) -> Void,
        completion: @escaping (Result<Value, RemoteAPIError>) -> Void) {
        guard let user, let environment = capabilities?.environmentId, let key = preferenceKey else {
            completion(.failure(.invalidConfiguration)); return
        }
        let revision = AppConfiguration.requestRevision
        let identity = identityGeneration
        func current() -> Bool { self.identityGeneration == identity && revision == AppConfiguration.requestRevision && self.preferenceKey == key }
        func request(refresh: Bool) {
            let ready: (Result<String, Error>) -> Void = { result in
                guard current() else { return }
                guard case .success(let token) = result else {
                    completion(.failure(.server(status: 401, code: 48011, message: L10n.text("cloud.auth.unavailable"), details: nil)))
                    return
                }
                guard Self.targetKey(token: token, environment: environment) == key else {
                    self.configure(user)
                    return
                }
                perform(self.api, token, ["X-Cloud-Environment-Id": environment]) { response in
                    guard current() else { return }
                    if case .failure(let error) = response, error.isUnauthorized, !refresh {
                        request(refresh: true)
                    } else {
                        completion(response)
                        if case .failure(.server(410, 48017, _, let details)) = response,
                           details?.reason == "ENVIRONMENT_CHANGED" { self.configure(user) }
                    }
                }
            }
            if refresh { auth.refreshAccessToken(for: user, completion: ready) }
            else { auth.accessToken(for: user, completion: ready) }
        }
        request(refresh: false)
    }

    func read<Value: Decodable>(_ path: String, cursor: String? = nil, query: [URLQueryItem] = [],
                                completion: @escaping (Result<Value, RemoteAPIError>) -> Void) {
        authorized({ api, token, headers, reply in
            api.get(path: "/api/cloud/v1/" + path, queryItems: query + (cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []),
                    accessToken: token, additionalHeaders: headers, completion: reply)
        }, completion: completion)
    }

    var browsingTaskHistory = false
    private var loadingNextTaskPage = false

    var isLoadingMoreTasks: Bool { listLoading && loadingNextTaskPage }

    func retryTaskList() {
        guard listError != nil else { return }
        loadTasks(more: loadingNextTaskPage)
    }

    func loadTasks(more: Bool = false) {
        guard capabilities != nil, !listLoading, !more || listCursor != nil else { return }
        let stamp = UUID()
        listGeneration = stamp
        loadingNextTaskPage = more
        listLoading = true
        listError = nil
        let cursor = more ? listCursor : nil
        let path = capabilities?.features.activityTaskList == true ? "task-activity" : "tasks"
        CloudTaskList.readWindow(keeping: tasks, after: cursor) { (next: String?, reply: @escaping (Result<CloudTaskList, RemoteAPIError>) -> Void) in
            guard self.listGeneration == stamp else { return }
            self.read(path, cursor: next, completion: reply)
        } completion: { result in
            guard self.listGeneration == stamp else { return }
            self.listLoading = false
            switch result {
            case .failure(.server(410, 48017, _, let details)) where more && details?.reason != "ENVIRONMENT_CHANGED":
                self.listCursor = nil
                self.loadTasks()
            case .failure(let error): self.listError = cloudUserMessage(error, fallback: "cloud.list.unavailable")
            case .success(let page):
                let visible = Dictionary(self.tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                self.tasks = page.items.map { item in
                    let row = item.reconciled(with: visible[item.id])
                    return row.reconciled(with: self.snapshotCache[item.id]?.listSummary(keeping: row))
                }
                self.listCursor = page.nextCursor
                self.hasLoadedTasks = true
            }
        }
    }

    static func validID(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
    }

    func decideSchedule(_ reference: ScheduleCardReference, approve: Bool,
                        completion: @escaping (Result<ScheduleAgentResult,RemoteAPIError>) -> Void) {
        struct Decision: Encodable { let approve: Bool; let revision: String }
        guard capabilities?.supportsScheduleAgent == true,
              openedTask?.id == reference.task, snapshot?.task.id == reference.task,
              snapshot?.run?.id == reference.run, snapshot?.run?.status == "succeeded",
              snapshot?.tools.items.contains(where: { reference.matches($0) }) == true,
              !sending, !hasPendingTurn, pendingControl == nil else {
            completion(.failure(.invalidConfiguration))
            return
        }
        let path = "/api/cloud/v1/tasks/\(reference.task)/runs/\(reference.run)/tools/\(reference.call)/schedule-confirm"
        authorized({ api, token, headers, reply in
            api.post(path: path, body: Decision(approve: approve, revision: reference.revision),
                     accessToken: token, additionalHeaders: headers, completion: reply)
        }, completion: { [weak self] (result: Result<ScheduleAgentResult,RemoteAPIError>) in
            if case .success(let receipt) = result, let self,
               self.snapshot?.task.id == reference.task,
               let index = self.snapshot?.tools.items.firstIndex(where: reference.matches) {
                // Stream/snapshot reconciliation advances the revision and event cursor together.
                self.snapshot?.tools.items[index].schedule = ScheduleAgentEnvelope(receipt)
            }
            completion(result)
        })
    }

    func wasRestoredFromMemoryCache(_ taskID: String) -> Bool {
        restoredCachedTaskID == taskID
    }

    private func storeSnapshotCache(_ value: CloudTaskSnapshot) {
        let id = value.task.id
        snapshotCache[id] = value
        snapshotCacheOrder.removeAll { $0 == id }
        snapshotCacheOrder.append(id)
        while snapshotCacheOrder.count > snapshotCacheLimit {
            let evicted = snapshotCacheOrder.removeFirst()
            snapshotCache.removeValue(forKey: evicted)
        }
    }

    func open(_ task: CloudTaskSummary, requireFreshSnapshot: Bool = false) {
        guard task.id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else { return }
        eventReadID = nil
        if requireFreshSnapshot {
            snapshot = nil
            restoredCachedTaskID = nil
        }
        if openedTask?.id != task.id {
            if freshlyCreatedTaskID != task.id { freshlyCreatedTaskID = nil }
            bufferedStreamEvents.removeAll()
            lastSnapshotTriggerSeq = nil
            needsReplay = false
            lastReplayDiagnostic = .distantPast
            nextOptions = nil
            originalFiles = [:]
            artifactDownloadStates = [:]
            activeThumbnailDownloads.removeAll()
            pagedSections.removeAll()
            previousRuns.removeAll()
            cancelTurnUsageRetries()
            lastTerminalCheck = .distantPast
            clearPreview()
            if !requireFreshSnapshot, let cached = snapshotCache[task.id],
               cached.task.version == task.version,
               cached.run?.isTerminal == true,
               !cached.messages.items.isEmpty {
                snapshot = cached
                appliedEventSeq = cached.snapshotSeq
                restoredCachedTaskID = task.id
            } else {
                snapshot = nil
                restoredCachedTaskID = nil
            }
        }
        openedTask = task
        let stamp = UUID()
        detailGeneration = stamp
        detailError = nil
        detailLoading = true
        isLoadingMessageHistory = false
        let version = capabilities?.messageProjectionVersions?.contains(2) == true ? 2 : nil
        let query = version.map { [URLQueryItem(name: "messageProjectionVersion", value: String($0))] } ?? []
        read("tasks/" + task.id + "/snapshot", query: query) { (result: Result<CloudTaskSnapshot, RemoteAPIError>) in
            guard self.detailGeneration == stamp, self.openedTask?.id == task.id else { return }
            switch result {
            case .success(var snapshot):
                snapshot.messageProjectionVersion = version
                guard snapshot.task.id == task.id else {
                    self.detailLoading = false
                    self.detailError = L10n.text("cloud.detail.unavailable")
                    return
                }
                self.installSnapshot(snapshot, generation: stamp)
            case .failure(.server(404, 48012, _, _)):
                self.retireTask(task.id)
            case .failure(let error):
                self.detailLoading = false
                self.detailError = cloudUserMessage(error, fallback: "cloud.detail.unavailable")
            }
        }
    }

    // Keep previously opened pages on screen until their replacement uses the new snapshot's cursors.
    private func installSnapshot(_ fresh: CloudTaskSnapshot, generation: UUID) {
        typealias PageKey = WritableKeyPath<CloudTaskSnapshot, CloudTaskSnapshot.Page>
        let sections: [(String, PageKey)] = [("messages", \.messages), ("tools", \.tools),
                                             ("questions", \.questions), ("artifacts", \.artifacts)]
        func itemID(_ item: CloudTaskSnapshot.Item, section: String) -> String? {
            switch section {
            case "messages": return item.messageId
            case "tools": return item.toolCallId
            case "questions": return item.questionId
            default: return item.artifactVersionID
            }
        }
        let previous = snapshot
        var rebuilt = fresh
        rebuilt.artifacts.items = CloudTaskSnapshot.distinctArtifactVersions(fresh.artifacts.items)
        var usedCursors = Set<String>()
        detailLoading = true
        func restore(_ index: Int) {
            guard detailGeneration == generation, openedTask?.id == fresh.task.id else { return }
            guard index < sections.count else {
                if previous?.snapshotSeq != rebuilt.snapshotSeq || previous?.run?.version != rebuilt.run?.version {
                    let run = rebuilt.run
                    let created = run?.createdAt.flatMap(RemoteISO8601.date)
                    let age = created.map { max(0, Int(Date().timeIntervalSince($0))) }
                    let field = DiagnosticLog.artifactField
                    RemoteSyncDiagnostics.record("cloud_snapshot task=\(field(rebuilt.task.id)) run=\(field(run?.id)) version=\(field(run?.version)) status=\(field(run?.status)) can_continue=\(rebuilt.task.canContinue) recovery=\(field(rebuilt.task.recoveryState)) phase=\(field(run?.phase)) reason=\(field(run?.reason)) error=\(field(run?.error?.code)) business=\(run?.error?.businessCode.map(String.init) ?? "none") attempt=\(field(run?.attemptId)) age_s=\(age.map(String.init) ?? "unknown") seq=\(field(rebuilt.snapshotSeq)) assistants=\(rebuilt.messages.items.filter { $0.role == "assistant" }.count)")
                }
                appliedEventSeq = rebuilt.snapshotSeq
                if let index = tasks.firstIndex(where: { $0.id == rebuilt.task.id }) {
                    let row = tasks[index]
                    tasks[index] = rebuilt.listSummary(keeping: row).reconciled(with: row)
                }
                snapshot = rebuilt
                detailLoading = false
                if let seq = UInt64(rebuilt.snapshotSeq), let triggered = lastSnapshotTriggerSeq {
                    if seq >= triggered {
                        lastSnapshotTriggerSeq = nil
                        needsReplay = false
                    } else {
                        needsReplay = true
                    }
                } else {
                    needsReplay = false
                }
                loadNextOptions(for: rebuilt.task)
                loadHistoricalRuns(refreshPendingUsage: true)
                if let currentRun = rebuilt.run, currentRun.isTerminal {
                    if let inlineUsage = currentRun.turnUsage {
                        recordTurnUsage(inlineUsage, for: currentRun.id, taskID: rebuilt.task.id, runIsTerminal: true)
                    }
                    if supportsTurnCredits, turnUsages[currentRun.id]?.status != "settled" {
                        refreshTurnUsage(for: currentRun.id, taskID: rebuilt.task.id, runIsTerminal: true, resetRetries: true)
                    }
                }
                if !needsReplay {
                    drainBufferedStreamEvents()
                }
                return
            }
            let (section, key) = sections[index]
            let old = previous?[keyPath: key].items
            let boundary = section == "messages" ? old?.first : old?.last
            let page = rebuilt[keyPath: key]
            guard pagedSections.contains(section), let boundary, let id = itemID(boundary, section: section),
                  !page.items.contains(where: { itemID($0, section: section) == id }), let cursor = page.cursor else {
                restore(index + 1)
                return
            }
            guard usedCursors.insert(section + "/" + cursor).inserted else {
                detailLoading = false
                detailError = L10n.text("cloud.detail.unavailable")
                return
            }
            read("tasks/" + fresh.task.id + "/" + section, cursor: cursor) { (result: Result<CloudTaskSnapshot.Page, RemoteAPIError>) in
                guard self.detailGeneration == generation, self.openedTask?.id == fresh.task.id else { return }
                switch result {
                case .success(var next) where next.snapshotId == fresh.snapshotId && next.snapshotSeq == fresh.snapshotSeq:
                    next.items = section == "messages" ? next.items + page.items : page.items + next.items
                    if section == "artifacts" { next.items = CloudTaskSnapshot.distinctArtifactVersions(next.items) }
                    rebuilt[keyPath: key] = next
                    restore(index)
                case .failure(.server(404, 48012, _, _)): self.retireTask(fresh.task.id)
                default:
                    self.detailLoading = false
                    self.detailError = L10n.text("cloud.detail.unavailable")
                }
            }
        }
        restore(0)
    }

    var supportsTurnCredits: Bool {
        capabilities?.features.turnCredits == true
    }

    var turnUsageQuery: [URLQueryItem] {
        supportsTurnCredits ? [URLQueryItem(name: "includeTurnUsage", value: "true")] : []
    }

    func turnUsage(for runID: String?) -> CloudTurnUsage? {
        guard let runID, !runID.isEmpty else { return nil }
        return turnUsages[runID]
    }

    func recordTurnUsage(_ usage: CloudTurnUsage?, for runID: String, taskID: String, runIsTerminal: Bool) {
        guard Self.validID(runID), let valid = usage?.validated else { return }
        guard turnUsageTaskMap[runID].map({ $0 == taskID }) ?? true else { return }
        if let scope = preferenceKey?.split(separator: "|").last {
            guard (scope.hasPrefix("enterprise.") ? "enterprise" : "personal") == valid.billingScope else { return }
        }
        if turnUsages[runID]?.status == "settled", valid.status != "settled" {
            return
        }
        turnUsages[runID] = valid
        turnUsageTaskMap[runID] = taskID
        if valid.needsRefresh && runIsTerminal {
            scheduleTurnUsageRetry(for: runID, taskID: taskID)
        } else {
            turnUsageRetries.removeValue(forKey: runID)?.cancel()
            turnUsageRetryAttempts.removeValue(forKey: runID)
        }
    }

    func refreshTurnUsage(for runID: String, taskID: String, runIsTerminal: Bool, resetRetries: Bool = false) {
        guard supportsTurnCredits, Self.validID(runID), !inFlightTurnUsageRuns.contains(runID) else { return }
        struct RunTurnUsagePayload: Decodable {
            let id, taskId: String?
            let status: String?
            let turnUsage: CloudTurnUsage?

            private enum CodingKeys: String, CodingKey { case id, taskId, status, turnUsage }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                id = try? c.decodeIfPresent(String.self, forKey: .id)
                taskId = try? c.decodeIfPresent(String.self, forKey: .taskId)
                status = try? c.decodeIfPresent(String.self, forKey: .status)
                turnUsage = (try? c.decodeIfPresent(CloudTurnUsage.self, forKey: .turnUsage))?.validated
            }

            var isTerminal: Bool {
                guard let status else { return false }
                return ["succeeded", "failed", "cancelled"].contains(status)
            }
        }
        if resetRetries {
            turnUsageRetryAttempts[runID] = 0
        }
        turnUsageRetries.removeValue(forKey: runID)?.cancel()
        inFlightTurnUsageRuns.insert(runID)
        let nextGen = (turnUsageGeneration[runID] ?? 0) &+ 1
        turnUsageGeneration[runID] = nextGen
        let identity = identityGeneration
        read("runs/" + runID, query: turnUsageQuery) { (result: Result<RunTurnUsagePayload, RemoteAPIError>) in
            self.inFlightTurnUsageRuns.remove(runID)
            guard self.identityGeneration == identity, self.turnUsageGeneration[runID] == nextGen else { return }
            switch result {
            case .success(let run):
                guard run.id == runID, run.taskId == nil || run.taskId == taskID else { return }
                let terminal = run.status != nil ? run.isTerminal : runIsTerminal
                RemoteSyncDiagnostics.record("cloud_turn_usage run=\(DiagnosticLog.artifactField(runID)) status=\(DiagnosticLog.artifactField(run.turnUsage?.status)) has_amount=\(run.turnUsage?.displayCreditsUsed != nil)")
                if let usage = run.turnUsage {
                    self.recordTurnUsage(usage, for: runID, taskID: taskID, runIsTerminal: terminal)
                } else if terminal, self.turnUsages[runID]?.status != "settled" {
                    self.scheduleTurnUsageRetry(for: runID, taskID: taskID)
                }
            case .failure(let error):
                RemoteSyncDiagnostics.record("cloud_turn_usage_error run=\(DiagnosticLog.artifactField(runID)) error=\(DiagnosticLog.outcome(result))")
                if runIsTerminal, self.turnUsages[runID]?.status != "settled" {
                    switch error {
                    case .transport, .server(408, _, _, _), .server(429, _, _, _), .server(500...599, _, _, _):
                        self.scheduleTurnUsageRetry(for: runID, taskID: taskID)
                    default:
                        break
                    }
                }
            }
        }
    }

    func refreshPendingTurnUsagesIfNeeded() {
        guard showsTaskDetail, supportsTurnCredits, let task = openedTask, let base = snapshot, base.task.id == task.id else { return }
        if let current = base.run, current.isTerminal {
            let cached = turnUsages[current.id]
            if cached == nil || cached?.needsRefresh == true {
                refreshTurnUsage(for: current.id, taskID: task.id, runIsTerminal: true, resetRetries: true)
            }
        }
        let needsHistoryRefresh = Set(base.timeline.compactMap { $0.item.runId })
            .filter { $0 != base.run?.id }
            .contains { runID in
                let cached = turnUsages[runID]
                return cached == nil || cached?.needsRefresh == true
            }
        if needsHistoryRefresh {
            loadHistoricalRuns(refreshPendingUsage: true)
        }
    }

    private func scheduleTurnUsageRetry(for runID: String, taskID: String) {
        guard showsTaskDetail, supportsTurnCredits, openedTask?.id == taskID else { return }
        let attempt = turnUsageRetryAttempts[runID] ?? 0
        guard attempt < turnUsageRetryDelays.count else { return }
        turnUsageRetryAttempts[runID] = attempt + 1
        let delay = turnUsageRetryDelays[attempt]
        let identity = identityGeneration
        turnUsageRetries.removeValue(forKey: runID)?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.identityGeneration == identity,
                  self.showsTaskDetail, self.openedTask?.id == taskID else { return }
            self.turnUsageRetries.removeValue(forKey: runID)
            let isTerminal = (self.snapshot?.run?.id == runID ? self.snapshot?.run?.isTerminal : self.previousRuns[runID]?.isTerminal) ?? true
            self.refreshTurnUsage(for: runID, taskID: taskID, runIsTerminal: isTerminal, resetRetries: false)
        }
        turnUsageRetries[runID] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func cancelTurnUsageRetries() {
        turnUsageRetries.values.forEach { $0.cancel() }
        turnUsageRetries.removeAll()
        turnUsageRetryAttempts.removeAll()
    }

    private func clearAllTurnUsages() {
        cancelTurnUsageRetries()
        turnUsages.removeAll()
        turnUsageTaskMap.removeAll()
        inFlightTurnUsageRuns.removeAll()
        turnUsageGeneration.removeAll()
    }

    private func clearTurnUsages(forTask taskID: String) {
        let runIDs = turnUsageTaskMap.compactMap { $0.value == taskID ? $0.key : nil }
        for runID in runIDs {
            turnUsageRetries.removeValue(forKey: runID)?.cancel()
            turnUsageRetryAttempts.removeValue(forKey: runID)
            turnUsages.removeValue(forKey: runID)
            turnUsageTaskMap.removeValue(forKey: runID)
            inFlightTurnUsageRuns.remove(runID)
            turnUsageGeneration.removeValue(forKey: runID)
        }
    }

    private func loadHistoricalRuns(refreshPendingUsage: Bool = false) {
        guard let base = snapshot else { return }
        let timelineRunIDs = Set(base.timeline.compactMap { $0.item.runId }).filter { $0 != base.run?.id }
        let missingRuns = timelineRunIDs.subtracting(previousRuns.keys)
        let missingUsageRuns: Set<String> = supportsTurnCredits ? timelineRunIDs.filter { runID in
            let cached = turnUsages[runID]
            return cached == nil || (refreshPendingUsage && cached?.needsRefresh == true)
        } : []
        let required = missingRuns.union(missingUsageRuns)
        guard !required.isEmpty else { return }
        struct Runs: Decodable { let items: [CloudTaskSnapshot.Run]; let nextCursor: String? }
        let stamp = detailGeneration
        var cursors = Set<String>()
        var seenRuns = Set<String>()
        let query = turnUsageQuery
        func load(_ cursor: String?) {
            read("tasks/" + base.task.id + "/runs", cursor: cursor, query: query) { (result: Result<Runs, RemoteAPIError>) in
                guard self.detailGeneration == stamp, self.openedTask?.id == base.task.id,
                      case .success(let page) = result else { return }
                for run in page.items where run.taskId == base.task.id {
                    seenRuns.insert(run.id)
                    if run.isTerminal {
                        self.previousRuns[run.id] = run
                    }
                    if let usage = run.turnUsage {
                        self.recordTurnUsage(usage, for: run.id, taskID: base.task.id, runIsTerminal: run.isTerminal)
                    }
                }
                if let next = page.nextCursor, cursors.insert(next).inserted,
                   required.contains(where: { !seenRuns.contains($0) }) { load(next) }
            }
        }
        load(nil)
    }

    func retireTask(_ id: String) {
        taskRetired.send(id)
        snapshotCache.removeValue(forKey: id)
        snapshotCacheOrder.removeAll { $0 == id }
        clearTurnUsages(forTask: id)
        if restoredCachedTaskID == id { restoredCachedTaskID = nil }
        if freshlyCreatedTaskID == id { freshlyCreatedTaskID = nil }
        if openedTask?.id == id {
            detailGeneration = UUID()
            openedTask = nil
            snapshot = nil
            nextOptions = nil
            originalFiles = [:]
            detailLoading = false
            isLoadingMessageHistory = false
            detailError = nil
            clearPreview()
        }
        listGeneration = UUID()
        listLoading = false
        tasks.removeAll { $0.id == id }
        loadTasks()
    }

    @discardableResult
    func more(_ path: String, _ key: WritableKeyPath<CloudTaskSnapshot, CloudTaskSnapshot.Page>,
              history: Bool = false, onFailure: (() -> Void)? = nil) -> Bool {
        guard !detailLoading, let base = snapshot, openedTask?.id == base.task.id,
              let cursor = base[keyPath: key].cursor else { return false }
        let stamp = detailGeneration
        detailLoading = true
        if history || path == "messages" { isLoadingMessageHistory = true }
        read("tasks/" + base.task.id + "/" + path, cursor: cursor) { (result: Result<CloudTaskSnapshot.Page, RemoteAPIError>) in
            guard self.detailGeneration == stamp, self.openedTask?.id == base.task.id else { return }
            self.detailLoading = false
            if history || path == "messages" { self.isLoadingMessageHistory = false }
            switch result {
            case .success(var page):
                guard page.snapshotId == base.snapshotId, page.snapshotSeq == base.snapshotSeq else {
                    self.open(base.task); return
                }
                let previous = base[keyPath: key].items
                page.items = path == "messages" ? page.items + previous : previous + page.items
                if path == "artifacts" {
                    page.items = CloudTaskSnapshot.distinctArtifactVersions(page.items)
                    if page.nextCursor == cursor { page.nextCursor = nil }
                }
                self.pagedSections.insert(path)
                self.snapshot?[keyPath: key] = page
                self.loadHistoricalRuns()
            case .failure(.server(410, _, _, _)): self.open(base.task)
            case .failure(let error):
                if let onFailure { onFailure() }
                else { self.detailError = cloudUserMessage(error, fallback: "cloud.detail.unavailable") }
            }
        }
        return true
    }

    func loadToolText(task: String, item: CloudTaskSnapshot.Item, part: String,
                      completion: @escaping (Result<String, RemoteAPIError>) -> Void) {
        guard openedTask?.id == task, let run = item.runId, let call = item.toolCallId, let revision = item.revision,
              let block = item.blocks?.first(where: { $0.type == "tool_" + part && $0.toolCallId == call }),
              let ref = block.contentRef, let url = ref.toolURL(task: task, run: run, call: call, revision: revision, part: part),
              let count = Int(ref.sizeBytes) else { completion(.failure(.invalidResponse)); return }
        authorized({ api, token, headers, reply in
            api.getBinary(path: url.percentEncodedPath, queryItems: url.queryItems ?? [], accessToken: token,
                          cloudEnvironment: headers["X-Cloud-Environment-Id"], maximumBytes: count,
                          accept: "text/plain", completion: reply)
        }) { (result: Result<RemoteBinaryResponse, RemoteAPIError>) in
            completion(result.flatMap { response in
                guard let text = ref.verifiedText(response.data) else { return .failure(.invalidResponse) }
                return .success(text)
            })
        }
    }

    func loadContent(_ item: CloudTaskSnapshot.Item) {
        guard !detailLoading, let base = snapshot, let message = item.messageId,
              message.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil,
              let ref = item.contentRef, let count = Int(ref.sizeBytes), count > 0,
              let url = URLComponents(string: ref.url), url.scheme == nil, url.host == nil,
              url.percentEncodedPath == "/api/cloud/v1/tasks/" + base.task.id + "/messages/" + message + "/content" else { return }
        let stamp = detailGeneration
        detailLoading = true
        authorized({ api, token, headers, reply in
            api.getBinary(path: url.percentEncodedPath, queryItems: url.queryItems ?? [], accessToken: token,
                          cloudEnvironment: headers["X-Cloud-Environment-Id"], maximumBytes: count, completion: reply)
        }) { (result: Result<RemoteBinaryResponse, RemoteAPIError>) in
            guard self.detailGeneration == stamp, self.openedTask?.id == base.task.id else { return }
            self.detailLoading = false
            switch result {
            case .success(let response):
                guard response.data.count == count, Self.digest(response.data) == ref.sha256,
                      var full = try? JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: response.data),
                      full.messageId == message, full.revision == item.revision,
                      let index = self.snapshot?.messages.items.firstIndex(where: { $0.messageId == message }) else {
                    self.detailError = RemoteAPIError.invalidResponse.localizedDescription; return
                }
                full.runId = item.runId
                full.firstSeq = item.firstSeq
                self.snapshot?.messages.items[index] = full
            case .failure(.server(410, _, _, _)): self.open(base.task)
            case .failure(let error): self.detailError = cloudUserMessage(error, fallback: "cloud.detail.unavailable")
            }
        }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    var creationPaused: Bool {
        capabilities?.admission.permitsCreateAttempt == false || (catalog != nil && creationOptions?.availability?.permitsCreateAttempt == false)
    }

    var canCreate: Bool {
        isCloud && !sending && pendingControl == nil && !hasPendingTurn && capabilities?.admission.permitsCreateAttempt == true
            && discovery == .ready && catalog != nil && !creationPaused && creationOptions != nil && model != nil
    }

    func create(text: String, assets: [CloudInput.Asset] = [], analytics: AnalyticsOperation? = nil) -> Bool {
        guard canCreate, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !assets.isEmpty,
              let catalog, let model, creationOptions?.models.contains(model) == true else { return false }
        let selected = capabilities?.features.turnSelection == true ? skills.sorted { $0.id < $1.id } : []
        let request = CloudTurnRequest(requestId: UUID().uuidString.lowercased(), catalogVersion: catalog.catalogVersion,
            executionMode: creationMode == "file_processing" ? creationMode : nil, expert: nil, model: .init(modelRef: model.modelRef, version: model.version),
            expectedVersion: nil, input: .init(text: text, assets: assets, preferredSkills: selected.isEmpty ? nil : selected,
                scheduleTimeZone: creationMode == "standard" ? capabilities?.scheduleTimeZone() : nil))
        return submit(CloudPendingTurn(supportsImageGeneration: capabilities?.features.imageGeneration == true && creationOptions?.imageGeneration?.available == true, taskID: nil, request: request), analytics: analytics)
    }

    func journalURL() throws -> URL {
        guard let preferenceKey else { throw RemoteAPIError.invalidConfiguration }
        var directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true).appendingPathComponent("CloudPending", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try directory.setResourceValues(attributes)
        let hash = Self.digest(Data(preferenceKey.utf8))
        return directory.appendingPathComponent(hash)
    }

    func submit(_ turn: CloudPendingTurn, analytics: AnalyticsOperation? = nil) -> Bool {
        guard permitsAISharing else { return false }
        do {
            let url = try journalURL()
            guard !sending, !FileManager.default.fileExists(atPath: url.path) else { return false }
            try JSONEncoder().encode(turn).write(to: url, options: [.atomic, .completeFileProtection])
            hasPendingTurn = true
            analytics?.record(stage: "local_result", outcome: "accepted", fields: [.commandID: turn.request.requestId])
            replayPending(analytics: analytics)
            return true
        } catch {
            analytics?.record(stage: "local_result", outcome: "failed", fields: [.reasonCode: "persistence"])
            writeError = cloudUserMessage(error)
            return false
        }
    }

    // Restore only the saved request body/ID in the current account and environment.
    // A late receipt refreshes history without stealing the current screen.
    func recoverPendingOperation() {
        guard !sending, isCloud || showsTaskDetail || pendingControl?.kind == .delete else { return }
        guard pendingControl != nil || hasPendingTurn else { return }
        recoveringOperation = true
        if pendingControl != nil {
            resolveControl(automatically: true)
        } else {
            replayPending(automatically: true)
        }
        if !sending { recoveringOperation = false }
    }

    func replayPending(automatically: Bool = false, analytics: AnalyticsOperation? = nil) {
        guard !sending, permitsAISharing else { return }
        do {
            let url = try journalURL()
            let turn = try JSONDecoder().decode(CloudPendingTurn.self, from: Data(contentsOf: url))
            sending = true
            let tracking = analytics ?? AppAnalytics.begin(.inputSubmit, [.operation: automatically ? "recovery" : "submit",
                .page: turn.taskID == nil ? "cloud_new" : "cloud_followup", .commandID: turn.request.requestId])
            if !automatically { writeError = nil; rejectedTurn = nil }
            let usesErrorContractV2 = capabilities?.errorContractVersions?.contains(2) == true
            let path = turn.taskID.map { "/api/cloud/v1/tasks/\($0)/runs" } ?? "/api/cloud/v1/tasks"
            authorized({ api, token, headers, reply in
                if turn.taskID == nil {
                    RemoteSyncDiagnostics.record("cloud_create_attempt request_id=\(DiagnosticLog.artifactField(turn.request.requestId)) expert=\(DiagnosticLog.artifactField(turn.request.expert?.id)) model=\(DiagnosticLog.artifactField(turn.request.model?.modelRef)) attachments=\(turn.request.input.assets.count)")
                }
                var headers = headers
                if turn.supportsImageGeneration != true {
                    headers["X-LobsterAI-Client-Capabilities"] = "cloud-model-presets-v1"
                }
                if usesErrorContractV2 { headers["X-Cloud-Error-Contract"] = "2" }
                api.post(path: path, body: turn.request, accessToken: token, additionalHeaders: headers, completion: reply)
            }) { (result: Result<CloudPendingTurn.Receipt, RemoteAPIError>) in
                self.sending = false
                func removeIntent() {
                    do {
                        try FileManager.default.removeItem(at: url)
                        self.hasPendingTurn = false
                    } catch { self.writeError = cloudUserMessage(error) }
                }
                switch result {
                case .success(let receipt):
                    guard receipt.matches(turn) else {
                        tracking.record(stage: "receipt", outcome: "failed", fields: [.reasonCode: "receipt_mismatch", .commandID: turn.request.requestId])
                        self.writeError = L10n.text("cloud.picker.tryLater")
                        return
                    }
                    tracking.record(stage: "receipt", outcome: "accepted", fields: [.commandID: turn.request.requestId])
                    if turn.taskID == nil {
                        RemoteSyncDiagnostics.record("cloud_create_receipt request_id=\(DiagnosticLog.artifactField(receipt.requestId)) task=\(DiagnosticLog.artifactField(receipt.task?.id ?? receipt.taskId)) run=\(DiagnosticLog.artifactField(receipt.run?.id ?? receipt.runId))")
                    }
                    self.writeError = nil
                    self.rejectedTurn = nil
                    self.releaseUploads(turn.request.input.assets)
                    removeIntent()
                    if receipt.resourceState == "deleted", let id = receipt.taskId {
                        self.writeError = L10n.text("cloud.detail.missing")
                        self.retireTask(id)
                        return
                    }
                    if turn.taskID == nil {
                        self.skills = []
                        self.acceptedText = turn.request.input.text
                    } else {
                        self.acceptedFollowup = turn.request.requestId
                    }
                    if let task = receipt.task {
                        if !automatically && turn.taskID == nil && self.isCloud {
                            self.freshlyCreatedTaskID = task.id
                            self.showsTaskDetail = true
                            self.open(task)
                        } else if self.openedTask?.id == task.id {
                            self.open(task)
                        }
                    }
                    self.loadTasks()
                case .failure(let error):
                    guard case .server(let status, let code, _, let details) = error else {
                        tracking.record(stage: "receipt", outcome: "unconfirmed", fields: [.commandID: turn.request.requestId])
                        self.writeError = cloudUserMessage(error)
                        return
                    }
                    let field = DiagnosticLog.artifactField
                    let failure = details?.error
                    RemoteSyncDiagnostics.record("cloud_turn_rejected request_id=\(field(turn.request.requestId)) task=\(field(turn.taskID)) status=\(status) code=\(code) reason=\(field(details?.reason)) error=\(field(failure?.code)) business=\(failure?.businessCode.map(String.init) ?? "none") diagnostic_id=\(field(details?.diagnosticId))")
                    let storageUnavailable = status == 503 && code == 48010 && details?.reason == "STORAGE_NOT_READY"
                    let definitiveClientError = (400..<500).contains(status) && ![401, 408, 410, 429].contains(status) && code != -1
                    let rejectedByLegacyRules = definitiveClientError || storageUnavailable || (status == 503 && failure?.isBillingRejection == true)
                    // Older servers mark every 503 retryable, including definitive billing rejections.
                    let rejectedByContract = usesErrorContractV2 && details?.retryable == false
                    tracking.record(stage: "receipt", outcome: rejectedByLegacyRules || rejectedByContract ? "rejected" : "unconfirmed",
                                    fields: [.commandID: turn.request.requestId])
                    if rejectedByLegacyRules || rejectedByContract {
                        removeIntent()
                    }

                    let fallback: String
                    if status == 422 && code == 48023 {
                        self.releaseUploads(turn.request.input.assets, abort: true)
                        fallback = cloudUserMessage(error)
                    } else if storageUnavailable {
                        fallback = L10n.text("cloud.admission.unavailable")
                    } else if turn.taskID != nil {
                        if (status == 409 && [48014, 48016, 48021].contains(code)) ||
                            ["MODEL_NOT_ALLOWED", "MODEL_NOT_READY", "CATALOG_CHANGED"].contains(details?.reason ?? "") {
                            if let task = self.openedTask, task.id == turn.taskID { self.open(task) }
                            fallback = code == 48021 ? L10n.text("cloud.turn.historyOnly") : CloudFileError.taskChanged.localizedDescription
                        } else {
                            fallback = cloudUserMessage(error)
                        }
                    } else {
                        switch details?.reason {
                        case "CATALOG_CHANGED", "MODEL_NOT_READY", "MODEL_NOT_ALLOWED":
                            fallback = L10n.text("cloud.picker.reviewModel")
                            self.refresh()
                        case "RELEASE_NOT_READY", "CLOUD_CONFIGURATION_MISSING", "ADMISSION_CLOSED":
                            fallback = L10n.text("cloud.picker.serviceHint")
                            self.refresh()
                        default:
                            fallback = L10n.text("cloud.picker.tryLater")
                        }
                    }
                    if let failure, !failure.message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self.rejectedTurn = RejectedTurn(taskID: turn.taskID, failure: failure, diagnosticID: details?.diagnosticId)
                    } else {
                        self.writeError = fallback
                    }
                }
            }
        } catch { writeError = cloudUserMessage(error) }
    }

    func clearAcceptedFollowup() { acceptedFollowup = nil }

    func clearAcceptedText() { acceptedText = nil }

    func stopTaskStream() {
        taskStream.stop()
        eventReadID = nil
        needsReplay = false
        bufferedStreamEvents.removeAll()
        lastSnapshotTriggerSeq = nil
    }

    /// Socket, HTTP replay and snapshot reads share one in-memory cursor.
    func maintainTaskStream() {
        guard showsTaskDetail, let task = openedTask, let base = snapshot,
              base.task.id == task.id else { stopTaskStream(); return }
        let identity = identityGeneration
        let revision = AppConfiguration.requestRevision
        func current(_ workspace: CloudWorkspace) -> Bool {
            workspace.identityGeneration == identity && workspace.openedTask?.id == task.id &&
                workspace.showsTaskDetail && AppConfiguration.requestRevision == revision
        }
        taskStream.onEvent = { [weak self] event in
            guard let self, current(self), let projection = self.snapshot else { return }
            let after = self.appliedEventSeq ?? projection.snapshotSeq
            guard let seq = UInt64(event.seq), let cursor = UInt64(after) else {
                self.needsReplay = true
                if !self.detailLoading && self.eventReadID == nil { self.refreshRunningTask() }
                return
            }
            if seq <= cursor { return }
            if self.bufferedStreamEvents.count >= self.bufferedStreamEventLimit {
                self.bufferedStreamEvents.removeAll()
                self.needsReplay = true
                if !self.detailLoading && self.eventReadID == nil { self.refreshRunningTask() }
                return
            }
            self.bufferedStreamEvents[seq] = event
            if self.detailLoading || self.eventReadID != nil { return }
            if self.needsReplay {
                self.refreshRunningTask()
                return
            }
            self.drainBufferedStreamEvents()
        }
        taskStream.onSnapshotNeeded = { [weak self] in
            guard let self, current(self) else { return }
            self.open(task)
        }
        taskStream.onRemoved = { [weak self] in
            guard let self, current(self) else { return }
            self.retireTask(task.id)
        }
        taskStream.maintain(task: task.id, afterSeq: appliedEventSeq ?? base.snapshotSeq,
                            origin: AppConfiguration.apiBaseURL, projectionVersion: base.messageProjectionVersion) { completion in
            self.authorized({ api, token, headers, reply in
                api.post(path: "/api/cloud/v1/connection-tickets", body: CloudTaskStream.TicketRequest(),
                         accessToken: token, additionalHeaders: headers, completion: reply)
            }, completion: completion)
        }
        if needsReplay || (!taskStream.subscribed && (base.run?.isTerminal != true || Date().timeIntervalSince(lastTerminalCheck) >= 15)) {
            if base.run?.isTerminal == true { lastTerminalCheck = Date() }
            refreshRunningTask()
        }
    }

    private func drainBufferedStreamEvents() {
        guard showsTaskDetail, let task = openedTask, !detailLoading, eventReadID == nil,
              var projection = snapshot, projection.task.id == task.id else { return }
        let after = appliedEventSeq ?? projection.snapshotSeq
        guard var cursor = UInt64(after) else { return }
        if !bufferedStreamEvents.isEmpty {
            for seq in bufferedStreamEvents.keys where seq <= cursor {
                bufferedStreamEvents.removeValue(forKey: seq)
            }
        }
        guard !bufferedStreamEvents.isEmpty else { return }

        var appliedAny = false
        while let nextEvent = bufferedStreamEvents.removeValue(forKey: cursor + 1) {
            if nextEvent.isTranscriptEvent {
                let batch = CloudChatEvents(latestSeq: nextEvent.seq, items: [nextEvent])
                if let next = batch.applyMessages(to: &projection, after: String(cursor)),
                   let nextCursor = UInt64(next) {
                    cursor = nextCursor
                    appliedAny = true
                } else {
                    if appliedAny {
                        appliedEventSeq = String(cursor)
                        snapshot = projection
                    }
                    bufferedStreamEvents.removeAll()
                    needsReplay = true
                    refreshRunningTask()
                    return
                }
            } else {
                if nextEvent.applyFailureNotice(to: &projection) || appliedAny {
                    appliedEventSeq = String(cursor)
                    snapshot = projection
                }
                let triggerSeq = cursor + 1
                if lastSnapshotTriggerSeq != triggerSeq {
                    lastSnapshotTriggerSeq = triggerSeq
                    open(task)
                } else {
                    needsReplay = true
                }
                return
            }
        }

        if appliedAny {
            appliedEventSeq = String(cursor)
            snapshot = projection
        }
        if !bufferedStreamEvents.isEmpty {
            needsReplay = true
            refreshRunningTask()
        }
    }

    /// Backfill on disconnect or when a frame arrived during a snapshot/page read.
    func refreshRunningTask() {
        guard let task = openedTask, let base = snapshot, eventReadID == nil, !detailLoading, base.task.id == task.id else { return }
        let stamp = detailGeneration
        let after = appliedEventSeq ?? base.snapshotSeq
        needsReplay = false
        let readID = UUID()
        eventReadID = readID
        authorized({ api, token, headers, reply in
            api.get(path: "/api/cloud/v1/tasks/" + task.id + "/events",
                    queryItems: [.init(name: "afterSeq", value: after), .init(name: "limit", value: "100")] + base.projectionQuery,
                    accessToken: token, additionalHeaders: headers, completion: reply)
        }) { (result: Result<CloudChatEvents, RemoteAPIError>) in
            guard self.eventReadID == readID else { return }
            self.eventReadID = nil
            guard self.detailGeneration == stamp, self.openedTask?.id == task.id else { return }
            switch result {
            case .success(let events):
                self.detailError = nil
                if self.detailLoading { self.needsReplay = true; return }
                if base.run?.isTerminal == false, Date().timeIntervalSince(self.lastReplayDiagnostic) >= 60 {
                    self.lastReplayDiagnostic = Date()
                    let field = DiagnosticLog.artifactField
                    RemoteSyncDiagnostics.record("cloud_events_read task=\(field(task.id)) run=\(field(base.run?.id)) subscribed=\(self.taskStream.subscribed) after=\(field(after)) latest=\(field(events.latestSeq)) count=\(events.items.count)")
                }
                guard events.latestSeq != after, var current = self.snapshot else {
                    self.drainBufferedStreamEvents()
                    return
                }
                if let next = events.applyMessages(to: &current, after: after) {
                    let hasMore = next != events.latestSeq
                    self.needsReplay = self.needsReplay || hasMore
                    self.appliedEventSeq = next
                    self.snapshot = current
                    if hasMore {
                        self.refreshRunningTask()
                    } else {
                        self.drainBufferedStreamEvents()
                    }
                } else {
                    if let prefixCursor = events.applyContiguousMessagePrefix(to: &current, after: after) {
                        self.appliedEventSeq = prefixCursor
                        self.snapshot = current
                    }
                    let cursor = UInt64(self.appliedEventSeq ?? after)
                    if let cursor, let event = events.items.first(where: { UInt64($0.seq).map { $0 > cursor } == true }),
                       UInt64(event.seq) == cursor + 1, event.applyFailureNotice(to: &current) {
                        self.snapshot = current
                    }
                    self.open(task)
                }
            case .failure(.decoding), .failure(.server(410, _, _, _)), .failure(.server(404, 48012, _, _)): self.open(task)
            case .failure(let error):
                self.needsReplay = true
                self.detailError = cloudUserMessage(error, fallback: "cloud.detail.unavailable")
            }
        }
    }


    func selectModel(_ value: CloudCatalog.Model) {
        model = value.matchingSelection(in: creationOptions?.models ?? [])
    }
}

/// Consume message-only batches atomically. Other projections and sequence gaps
/// use a fresh authoritative snapshot, keeping its history cursors independent.
struct CloudChatEvents: Decodable {
    struct Event: Decodable {
        let taskId, seq, eventType: String
        let runId: String?
        let payload: Payload?
        struct Payload: Decodable {
            let messageId, baseRevision, revision, blockId, text: String?
        }
        let tool: CloudTaskSnapshot.Item?
        let failedRun: CloudTaskSnapshot.Run?
        let message: CloudTaskSnapshot.Item?

        /// Keep permission to continue tied to the next task snapshot.
        func applyFailureNotice(to snapshot: inout CloudTaskSnapshot) -> Bool {
            guard taskId == snapshot.task.id, let failedRun, failedRun.status == "failed",
                  failedRun.id == runId, failedRun.id == snapshot.run?.id,
                  let failure = failedRun.displayFailure else { return false }
            snapshot.run?.error = failure
            return true
        }
        enum CodingKeys: String, CodingKey { case taskId, seq, eventType, runId, payload }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            taskId = try c.decode(String.self, forKey: .taskId)
            seq = try c.decode(String.self, forKey: .seq)
            eventType = try c.decode(String.self, forKey: .eventType)
            runId = try c.decodeIfPresent(String.self, forKey: .runId)
            payload = eventType == "message.delta" ? try c.decode(Payload.self, forKey: .payload) : nil
            failedRun = eventType == "run.updated" ? try? c.decode(CloudTaskSnapshot.Run.self, forKey: .payload) : nil
            tool = eventType == "tool.upsert" ? try c.decode(CloudTaskSnapshot.Item.self, forKey: .payload) : nil
            message = eventType == "message.upsert" ? try c.decode(CloudTaskSnapshot.Item.self, forKey: .payload) : nil
        }

        var isTranscriptEvent: Bool {
            eventType == "message.upsert" || eventType == "message.delta" || eventType == "tool.upsert"
        }
    }
    let latestSeq: String
    let items: [Event]

    private static func applyMessageEvent(
        _ event: Event,
        to messages: inout [CloudTaskSnapshot.Item]
    ) -> Bool {
        if var message = event.message, let id = message.messageId, let revision = UInt64(message.revision ?? "") {
            message.runId = event.runId
            if let index = messages.firstIndex(where: { $0.messageId == id }) {
                guard let prior = UInt64(messages[index].revision ?? ""), revision > prior, revision - prior == 1 else { return false }
                message.firstSeq = messages[index].firstSeq
                messages[index] = message
            } else {
                guard revision == 1 else { return false }
                message.firstSeq = event.seq
                messages.append(message)
            }
            return true
        }
        if let delta = event.payload, let id = delta.messageId, let fragment = delta.text,
           let index = messages.firstIndex(where: { $0.messageId == id }),
           messages[index].contentRef == nil, messages[index].revision == delta.baseRevision,
           let prior = UInt64(delta.baseRevision ?? ""), let revision = UInt64(delta.revision ?? ""),
           revision > prior, revision - prior == 1 {
            if let block = delta.blockId {
                guard let n = messages[index].blocks?.firstIndex(where: { ($0.blockId ?? $0.id) == block }) else { return false }
                let previous = messages[index].blocks?[n].text ?? ""
                messages[index].blocks?[n].text = previous + fragment
            } else {
                messages[index].text = (messages[index].text ?? "") + fragment
            }
            messages[index].revision = delta.revision
            return true
        }
        return false
    }

    private static func applyTranscriptEvent(_ event: Event, to snapshot: inout CloudTaskSnapshot) -> Bool {
        guard var tool = event.tool else { return applyMessageEvent(event, to: &snapshot.messages.items) }
        guard let run = event.runId, let call = tool.toolCallId, let revision = UInt64(tool.revision ?? ""),
              tool.status != nil, tool.name != nil else { return false }
        tool.runId = run
        if let index = snapshot.tools.items.firstIndex(where: { $0.toolCallId == call }) {
            let prior = snapshot.tools.items[index]
            guard prior.runId == run, let previous = UInt64(prior.revision ?? ""),
                  revision > previous, revision - previous == 1 else { return false }
            tool.firstSeq = prior.firstSeq
            snapshot.tools.items[index] = tool
        } else {
            guard revision == 1 else { return false }
            tool.firstSeq = event.seq
            snapshot.tools.items.append(tool)
        }
        return true
    }

    func applyMessages(to snapshot: inout CloudTaskSnapshot, after: String) -> String? {
        guard var cursor = UInt64(after), let latest = UInt64(latestSeq), latest >= cursor else { return nil }
        var projection = snapshot
        for event in items {
            guard event.taskId == snapshot.task.id, let seq = UInt64(event.seq), seq <= latest else { return nil }
            if seq <= cursor { continue }
            guard seq - cursor == 1 else { return nil }
            guard Self.applyTranscriptEvent(event, to: &projection) else { return nil }
            cursor = seq
        }
        guard String(cursor) != after else { return nil }
        snapshot = projection
        return String(cursor)
    }

    /// Apply any valid contiguous leading message events before falling back to a snapshot
    /// for a trailing control/tool event, so live message progress is never discarded.
    func applyContiguousMessagePrefix(to snapshot: inout CloudTaskSnapshot, after: String) -> String? {
        guard var cursor = UInt64(after), let latest = UInt64(latestSeq), latest >= cursor else { return nil }
        var projection = snapshot
        for event in items {
            guard event.taskId == snapshot.task.id, let seq = UInt64(event.seq), seq <= latest else { break }
            if seq <= cursor { continue }
            guard seq - cursor == 1 else { break }
            guard Self.applyTranscriptEvent(event, to: &projection) else { break }
            cursor = seq
        }
        guard String(cursor) != after else { return nil }
        snapshot = projection
        return String(cursor)
    }
}

extension CloudTaskSnapshot {
    struct Row: Identifiable {
        enum Kind: String { case message, tool, question, artifact }
        let kind: Kind
        let id: String
        let item: Item
        var files: [Item] = []

        var hasAnswerContent: Bool {
            item.contentRef != nil
                || !item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || item.assets?.isEmpty == false
                || !files.isEmpty
        }
    }

    struct TimelineEntry: Identifiable {
        let first: Row
        var followingTools: [Row] = []
        var id: String { first.id }

        var toolGroupTitle: String {
            let count = followingTools.count + 1
            let failed = ([first] + followingTools).filter { ($0.item.outcome ?? $0.item.status) == "failed" }.count
            return failed == 0 ? L10n.text("cloud.tool.process", count) : L10n.text("cloud.tool.processFailures", count, failed)
        }
    }

    var timelineEntries: [TimelineEntry] {
        var entries: [TimelineEntry] = []
        func canGroup(_ row: Row) -> Bool {
            guard row.kind == .tool, let id = row.item.runId else { return false }
            return !(id == run?.id && run?.isTerminal == false &&
                     ["running", "queued", "waiting_user"].contains(row.item.status) && row.item.outcome == nil)
        }
        for row in timeline {
            if canGroup(row), let previous = entries.last?.first, canGroup(previous),
               previous.item.runId == row.item.runId {
                entries[entries.count - 1].followingTools.append(row)
            } else {
                entries.append(TimelineEntry(first: row))
            }
        }
        return entries
    }

    private var assistantIDs: Set<String> {
        Set(messages.items.filter { $0.role == "assistant" }.compactMap(\.messageId))
    }

    var unassignedFiles: [Item] {
        let ids = assistantIDs
        return artifacts.items.filter { $0.runId == nil && !ids.contains($0.messageId ?? "") }
    }

    var timeline: [Row] {
        let ids = assistantIDs
        let linked = Dictionary(grouping: artifacts.items.filter { ids.contains($0.messageId ?? "") }, by: { $0.messageId ?? "" })
        var rows: [Row] = []
        func append(_ kind: Row.Kind, _ item: Item, _ key: String?) {
            guard let key else { return }
            rows.append(Row(kind: kind, id: kind.rawValue + "/" + key, item: item,
                            files: kind == .message ? linked[key] ?? [] : []))
        }
        for item in messages.items { append(.message, item, item.messageId) }
        for item in tools.items { append(.tool, item, item.toolCallId) }
        for item in questions.items { append(.question, item, item.questionId) }
        for item in artifacts.items where item.runId != nil && !ids.contains(item.messageId ?? "") {
            append(.artifact, item, item.artifactVersionID)
        }
        // The initial position is fixed across revisions. Preserve page order for older projections.
        return rows.enumerated().sorted { left, right in
            let l = UInt64(left.element.item.firstSeq ?? "") ?? UInt64.max
            let r = UInt64(right.element.item.firstSeq ?? "") ?? UInt64.max
            return l == r ? left.offset < right.offset : l < r
        }.map(\.element)
    }

    enum ActivityStep: Identifiable {
        case thinking(id: String, text: String, runId: String?, createdAt: String? = nil, activityOnly: Bool = false)
        case tool(Row)

        var id: String {
            switch self {
            case .thinking(let id, _, _, _, _): return id
            case .tool(let row): return row.id
            }
        }

        var runId: String? {
            switch self {
            case .thinking(_, _, let runId, _, _): return runId
            case .tool(let row): return row.item.runId
            }
        }

        var remoteBlock: RemoteContentBlock {
            switch self {
            case .thinking(let id, let text, _, _, _):
                return RemoteContentBlock(
                    blockId: id, type: "thinking", text: text, contentRef: nil,
                    toolCallId: nil, toolName: nil, display: nil,
                    artifactId: nil, artifactVersion: nil, assetId: nil, assetVersion: nil,
                    referenceMode: nil, version: nil, intent: nil, name: nil,
                    mimeType: nil, sizeBytes: nil, availability: nil, reason: nil
                )
            case .tool(let row):
                return RemoteContentBlock(
                    blockId: row.id, type: "tool_input",
                    text: row.item.toolInputText, contentRef: nil,
                    toolCallId: row.item.toolCallId ?? row.id, toolName: row.item.name, display: nil,
                    artifactId: nil, artifactVersion: nil, assetId: nil, assetVersion: nil,
                    referenceMode: nil, version: nil, intent: nil, name: nil,
                    mimeType: nil, sizeBytes: nil, availability: nil, reason: nil
                )
            }
        }

        func remoteToolState(run: Run?) -> RemoteToolState? {
            guard case .tool(let row) = self else { return nil }
            let item = row.item
            let effectiveStatus: String
            if item.outcome == "unknown" {
                effectiveStatus = "pending"
            } else if let run, run.id == item.runId, run.isTerminal,
                      ["queued", "running", "waiting_user"].contains(item.status) {
                effectiveStatus = "pending"
            } else {
                effectiveStatus = item.status ?? ""
            }
            return RemoteToolState(
                toolCallId: item.toolCallId ?? row.id,
                runId: item.runId,
                revision: item.revision ?? "1",
                name: item.name ?? "",
                status: effectiveStatus,
                summary: item.summary ?? "",
                startedAt: nil,
                finishedAt: nil,
                error: nil,
                summaryTruncated: nil
            )
        }
    }

    enum ResponseSection: Identifiable {
        case activity(id: String, steps: [ActivityStep])
        case row(Row)

        var id: String {
            switch self {
            case .activity(let id, _): return id
            case .row(let row): return row.id
            }
        }

        var isAssistantReply: Bool {
            guard case .row(let row) = self, row.kind == .message, row.item.role == "assistant",
                  row.item.contentRef == nil, row.item.status != "error" else {
                return false
            }
            return !row.files.isEmpty || !row.item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    enum ConversationEntry: Identifiable {
        case user(Row)
        case question(Row)
        case response(id: String, runId: String?, sections: [ResponseSection], rowIDs: [String])

        var id: String {
            switch self {
            case .user(let row), .question(let row): return row.id
            case .response(let id, _, _, _): return id
            }
        }

        var runId: String? {
            switch self {
            case .user(let row), .question(let row): return row.item.runId
            case .response(_, let runId, _, _): return runId
            }
        }

        var rowIDs: [String] {
            switch self {
            case .user(let row), .question(let row): return [row.id]
            case .response(_, _, _, let rowIDs): return rowIDs
            }
        }

        var role: String? {
            switch self {
            case .user(let row), .question(let row): return row.item.role
            case .response: return "assistant"
            }
        }
    }

    struct ProcessPresentation {
        let folded: [ResponseSection]
        let visible: [ResponseSection]
    }

    /// Show the latest output at the first position occupied by that filename in the run.
    /// Rewriting a file can produce a new artifact ID, even within a single response.
    static func turnDeliverables(in sections: [ResponseSection]) -> [Item] {
        struct FileKey: Hashable {
            let runID: String
            let name: String
        }
        var seen = Set<String>()
        var positions: [FileKey: Int] = [:]
        var result: [Item] = []
        for section in sections {
            guard case .row(let row) = section else { continue }
            let files = row.kind == .artifact ? [row.item] : row.files
            for file in files where seen.insert(file.artifactVersionID).inserted {
                guard let runID = file.runId ?? row.item.runId, !runID.isEmpty,
                      let name = file.fileName, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    result.append(file)
                    continue
                }
                let key = FileKey(runID: runID, name: name)
                if let index = positions[key] {
                    if shouldReplaceDeliverable(result[index], with: file) {
                        result[index] = file
                    }
                } else {
                    positions[key] = result.count
                    result.append(file)
                }
            }
        }
        return result
    }

    private static func shouldReplaceDeliverable(_ current: Item, with candidate: Item) -> Bool {
        // Message-linked files follow the message's position, which may precede an older output.
        let seq = UInt64(candidate.firstSeq ?? "")
        let priorSeq = UInt64(current.firstSeq ?? "")
        if let seq, let priorSeq, seq != priorSeq { return seq > priorSeq }
        if let id = candidate.artifactId, id == current.artifactId,
           let version = UInt64(candidate.version ?? ""), let prior = UInt64(current.version ?? ""), version != prior {
            return version > prior
        }
        // Loading older pages can append legacy files without sequence numbers.
        if seq != priorSeq { return seq != nil }
        let date = candidate.createdAt.flatMap(RemoteISO8601.date)
        let prior = current.createdAt.flatMap(RemoteISO8601.date)
        return (date ?? .distantPast) > (prior ?? .distantPast)
    }

    /// Progress and the answer may arrive as consecutive messages after the last
    /// activity. Keep the last complete text together with all its Markdown blocks.
    fileprivate static func answerStartIndex(in sections: [ResponseSection]) -> Int {
        guard let activity = sections.lastIndex(where: {
            if case .activity = $0 { return true }
            return false
        }), activity + 1 < sections.count else { return 0 }
        let start = activity + 1
        guard case .activity(_, let steps) = sections[activity], steps.contains(where: {
            if case .tool = $0 { return true }
            return false
        }) else { return start }
        let replies = sections[start...].prefix(while: \.isAssistantReply)
        return replies.indices.last ?? start
    }

    static func trailingReplyTexts(in sections: [ResponseSection]) -> [String] {
        let start = answerStartIndex(in: sections)
        var texts: [String] = []
        for section in sections[start...].reversed() {
            switch section {
            case .activity:
                if !texts.isEmpty { return texts.reversed() }
            case .row(let row):
                guard row.kind == .message, row.item.role == "assistant" else { continue }
                let text = row.item.displayText.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { texts.append(text) }
            }
        }
        return texts.reversed()
    }

    static func processPresentation(
        in sections: [ResponseSection],
        isInProgress: Bool, interrupted: Bool = false
    ) -> ProcessPresentation {
        // Keep every timestamp in the transcript for turnInterval. Only collapse labels for display.
        let sections = sections.map { section -> ResponseSection in
            guard case .activity(let id, let steps) = section, steps.count > 1 else { return section }
            var displayed: [ActivityStep] = []
            for step in steps {
                if case .thinking(_, let text, let runID, _, true) = step,
                   case .thinking(_, let previous, let previousRunID, _, true) = displayed.last,
                   runID == previousRunID,
                   text.trimmingCharacters(in: .whitespacesAndNewlines) == previous.trimmingCharacters(in: .whitespacesAndNewlines) {
                    continue
                }
                displayed.append(step)
            }
            return .activity(id: id, steps: displayed)
        }
        guard !isInProgress else {
            return ProcessPresentation(folded: [], visible: sections)
        }
        // Cloud delivers the terminal error/stop separately from the transcript. It is
        // the trailing result when execution stops at a tool, just like an inline error.
        if interrupted, case .activity? = sections.last {
            var folded: [ResponseSection] = []
            var visible: [ResponseSection] = []
            for section in sections {
                if case .row(var row) = section {
                    if row.kind == .artifact { visible.append(section); continue }
                    visible += row.files.map { .row(Row(kind: .artifact, id: $0.artifactVersionID, item: $0)) }
                    row.files = []
                    folded.append(.row(row))
                } else {
                    folded.append(section)
                }
            }
            return ProcessPresentation(folded: folded, visible: visible)
        }
        let answerStart = answerStartIndex(in: sections)
        guard answerStart > 0 else {
            return ProcessPresentation(folded: [], visible: sections)
        }
        return ProcessPresentation(
            folded: Array(sections[..<answerStart]),
            visible: Array(sections[answerStart...])
        )
    }

    /// Maps each runId to the last visible assistant message row ID that can host the turn's footer credits.
    func lastVisibleAssistantRowIDByRun(
        entries: [ConversationEntry],
        runs: [String: Run]
    ) -> [String: String] {
        let lastResponseID = entries.last(where: {
            if case .response = $0 { return true }
            return false
        })?.id
        var result: [String: String] = [:]
        for entry in entries {
            guard case .response(let id, let runId, let sections, _) = entry,
                  case .row = sections.last else { continue }
            let isRunInProgress = run?.isTerminal == false
                && ((runId != nil && runId == run?.id) || (runId == nil && id == lastResponseID))
            let responseRun = runId.flatMap { $0 == run?.id ? run : runs[$0] }
                ?? (runId == nil && id == lastResponseID ? run : nil)
            let presentation = Self.processPresentation(
                in: sections,
                isInProgress: isRunInProgress,
                interrupted: ["failed", "cancelled"].contains(responseRun?.status)
            )
            for section in presentation.visible {
                guard case .row(let row) = section,
                      row.kind == .message,
                      row.item.role == "assistant",
                      row.item.contentRef == nil,
                      !row.item.displayText.isEmpty,
                      let effectiveRunID = row.item.runId ?? runId ?? (id == lastResponseID ? run?.id : nil)
                else { continue }
                result[effectiveRunID] = row.id
            }
        }
        return result
    }

    private var conversationRows: [Row] {
        // A generated file can arrive before the final answer or be linked to a
        // process message. Present the turn's files with its last answer.
        let rows = timeline
        var answerByRun: [String: String] = [:]
        var toolRuns = Set<String>()
        for row in rows {
            guard let run = row.item.runId else { continue }
            if row.kind == .tool { toolRuns.insert(run) }
            guard row.kind == .message, row.item.role == "assistant" else { continue }
            // A file-only tool result belongs to its own message, even after progress text.
            if row.item.contentRef != nil || !row.item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || (!row.files.isEmpty && toolRuns.contains(run)) {
                answerByRun[run] = row.id
            }
        }
        var filesByAnswer: [String: [Item]] = [:]
        for row in rows {
            guard let run = row.item.runId, let answer = answerByRun[run] else { continue }
            filesByAnswer[answer, default: []] += row.kind == .artifact ? [row.item] : row.files
        }

        return rows.compactMap { original in
            var row = original
            if let run = row.item.runId, answerByRun[run] != nil {
                if row.kind == .artifact { return nil }
                row.files = filesByAnswer[row.id] ?? []
            }
            return row
        }
    }

    var conversationEntries: [ConversationEntry] {
        var entries: [ConversationEntry] = []
        var pendingRunID: String?
        var pendingSections: [ResponseSection] = []
        var pendingSteps: [ActivityStep] = []
        var pendingRowIDs: [String] = []
        var pendingFirstID: String?

        func flushSteps() {
            guard !pendingSteps.isEmpty else { return }
            let id = "activity/" + (pendingSteps.first?.id ?? UUID().uuidString)
            pendingSections.append(.activity(id: id, steps: pendingSteps))
            pendingSteps = []
        }

        func flushResponse() {
            flushSteps()
            guard !pendingSections.isEmpty else {
                pendingRunID = nil
                pendingRowIDs = []
                pendingFirstID = nil
                return
            }
            let id = "response/" + (pendingFirstID ?? pendingSections[0].id)
            entries.append(.response(
                id: id,
                runId: pendingRunID,
                sections: pendingSections,
                rowIDs: pendingRowIDs
            ))
            pendingRunID = nil
            pendingSections = []
            pendingRowIDs = []
            pendingFirstID = nil
        }

        for row in conversationRows {
            switch row.kind {
            case .message where row.item.role == "user":
                flushResponse()
                entries.append(.user(row))
            case .question:
                flushResponse()
                entries.append(.question(row))
            case .tool:
                if let current = pendingRunID, let next = row.item.runId, current != next {
                    flushResponse()
                }
                if pendingFirstID == nil { pendingFirstID = row.id }
                if pendingRunID == nil { pendingRunID = row.item.runId }
                pendingRowIDs.append(row.id)
                pendingSteps.append(.tool(row))
            case .message:
                if let current = pendingRunID, let next = row.item.runId, current != next {
                    flushResponse()
                }
                if pendingFirstID == nil { pendingFirstID = row.id }
                if pendingRunID == nil { pendingRunID = row.item.runId }
                pendingRowIDs.append(row.id)
                for (index, block) in row.item.thinkingBlocks.enumerated() {
                    if let text = block.text {
                        let blockID = block.blockId ?? block.id ?? String(index)
                        pendingSteps.append(.thinking(
                            id: row.id + "/thinking/" + blockID,
                            text: text,
                            runId: row.item.runId,
                            createdAt: row.item.createdAt,
                            activityOnly: block.displayKind == "activity"
                        ))
                    }
                }
                if row.hasAnswerContent {
                    flushSteps()
                    pendingSections.append(.row(row))
                }
            case .artifact:
                if let current = pendingRunID, let next = row.item.runId, current != next {
                    flushResponse()
                }
                if pendingFirstID == nil { pendingFirstID = row.id }
                if pendingRunID == nil { pendingRunID = row.item.runId }
                pendingRowIDs.append(row.id)
                flushSteps()
                pendingSections.append(.row(row))
            }
        }
        flushResponse()
        return entries
    }

    /// Match desktop getTurnStartTimestamp / getTurnEndTimestamp for Cloud turns:
    /// collect timestamps from the preceding user message, response thinking/tool/message items,
    /// and fallback run start/finish timestamps when paginated history omits the user message.
    func turnInterval(
        forResponseAt index: Int,
        in entries: [ConversationEntry],
        runs: [String: Run] = [:]
    ) -> DateInterval? {
        guard entries.indices.contains(index),
              case .response(_, let runId, let sections, _) = entries[index] else {
            return nil
        }

        var timestamps: [String] = []
        func append(_ value: String?) {
            if let value, !value.isEmpty { timestamps.append(value) }
        }
        func collect(from sections: [ResponseSection]) {
            for section in sections {
                switch section {
                case .activity(_, let steps):
                    for step in steps {
                        switch step {
                        case .thinking(_, _, _, let createdAt, _):
                            append(createdAt)
                        case .tool(let row):
                            append(row.item.createdAt)
                            append(row.item.startedAt)
                            append(row.item.finishedAt)
                            append(row.item.updatedAt)
                        }
                    }
                case .row(let row):
                    append(row.item.createdAt)
                    append(row.item.updatedAt)
                    for file in row.files {
                        append(file.createdAt)
                    }
                }
            }
        }

        collect(from: sections)

        var foundPrecedingUser = false
        var cursor = index - 1
        while cursor >= 0 {
            switch entries[cursor] {
            case .user(let row):
                if runId == nil || row.item.runId == nil || row.item.runId == runId {
                    append(row.item.createdAt)
                    foundPrecedingUser = true
                }
                cursor = -1
            case .question(let row):
                if runId == nil || row.item.runId == nil || row.item.runId == runId {
                    append(row.item.createdAt)
                    cursor -= 1
                } else {
                    cursor = -1
                }
            case .response(_, let prevRunId, let prevSections, _):
                if let runId, prevRunId == runId {
                    collect(from: prevSections)
                    cursor -= 1
                } else {
                    cursor = -1
                }
            }
        }

        let resolvedRun: Run? = {
            if let runId {
                return runId == run?.id ? run : runs[runId]
            }
            let hasLaterResponse = entries[(index + 1)...].contains {
                if case .response = $0 { return true }
                return false
            }
            return hasLaterResponse ? nil : run
        }()

        if let resolvedRun {
            if !foundPrecedingUser {
                append(resolvedRun.createdAt)
                append(resolvedRun.startedAt)
            }
            if resolvedRun.isTerminal {
                append(resolvedRun.endedAt)
                append(resolvedRun.finishedAt)
                append(resolvedRun.completedAt)
            }
        }

        let dates = timestamps.compactMap(RemoteResponseActivityDateParser.date(from:))
            .filter { $0.timeIntervalSince1970 > 0 }
        guard let start = dates.min(), let end = dates.max() else { return nil }
        return DateInterval(start: start, end: end)
    }

    func hasVisibleRunContent(for run: Run) -> Bool {
        if tools.items.contains(where: { $0.runId == run.id }) {
            return true
        }
        return messages.items.contains {
            $0.role == "assistant"
                && $0.runId == run.id
                && (!$0.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || !$0.thinkingBlocks.isEmpty
                    || $0.contentRef != nil
                    || $0.assets?.isEmpty == false)
        }
    }

    func liveStatusLabel(
        for run: Run,
        toolTitle: (Item) -> String
    ) -> String {
        let activeTools = tools.items.filter { $0.runId == run.id && $0.status == "running" }
        if let latestTool = activeTools.last {
            return RemoteActivityPresentation.liveToolStatusLabel(
                toolName: latestTool.name,
                inputText: latestTool.summary ?? "",
                stepLineLabel: toolTitle(latestTool)
            )
        }
        let entries = conversationEntries
        let latestResponse = entries.reversed().first { entry in
            if case .response(_, let runId, _, _) = entry {
                return runId == run.id || runId == nil
            }
            return false
        }
        if case .response(_, _, let sections, _) = latestResponse {
            if case .activity(_, let steps) = sections.last,
               case .thinking = steps.last {
                return L10n.text("remote.activity.thinking")
            }
            if case .row(let row) = sections.last,
               row.kind == .message,
               row.item.role == "assistant",
               !row.item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return L10n.text("remote.activity.status.replying")
            }
        }
        let hasReply = messages.items.contains {
            $0.role == "assistant" && $0.runId == run.id && !$0.displayText.isEmpty
        }
        return L10n.text(hasReply ? "remote.activity.status.replying" : "remote.activity.thinking")
    }

    struct HeaderActivity: Equatable {
        enum Kind: Equatable {
            case idle, queued, thinking, executing, responding, waiting, stopping, succeeded, failed, cancelled
        }

        let runID: String?
        let kind: Kind
        let detailLabel: String?

        init(runID: String?, kind: Kind, detailLabel: String? = nil) {
            self.runID = runID
            self.kind = kind
            self.detailLabel = detailLabel
        }
    }

    func headerActivity() -> HeaderActivity {
        guard let run else { return HeaderActivity(runID: nil, kind: .idle) }
        switch run.status {
        case "queued":
            return HeaderActivity(runID: run.id, kind: .queued, detailLabel: L10n.text("cloud.run.queued"))
        case "preparing", "starting_sandbox", "starting":
            return HeaderActivity(runID: run.id, kind: .queued, detailLabel: L10n.text("cloud.run.preparing"))
        case "persisting":
            return HeaderActivity(runID: run.id, kind: .executing, detailLabel: L10n.text("cloud.run.persisting"))
        case "reconciling":
            return HeaderActivity(runID: run.id, kind: .executing, detailLabel: L10n.text("cloud.run.reconciling"))
        case "running":
            let activeTools = tools.items.filter {
                $0.runId == run.id && ["pending", "queued", "starting", "running"].contains($0.status ?? "")
            }
            if let latestTool = activeTools.last {
                let detail = RemoteActivityPresentation.liveToolStatusLabel(
                    toolName: latestTool.name,
                    inputText: latestTool.summary ?? "",
                    deduplicateWithStepLine: false
                )
                return HeaderActivity(runID: run.id, kind: .executing, detailLabel: detail)
            }
            let entries = conversationEntries
            let latestResponse = entries.reversed().first { entry in
                if case .response(_, let runId, _, _) = entry {
                    return runId == run.id || runId == nil
                }
                return false
            }
            if case .response(_, _, let sections, _) = latestResponse {
                if case .activity(_, let steps) = sections.last,
                   case .thinking = steps.last {
                    return HeaderActivity(runID: run.id, kind: .thinking)
                }
                if case .row(let row) = sections.last,
                   row.kind == .message,
                   row.item.role == "assistant",
                   !row.item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return HeaderActivity(runID: run.id, kind: .responding)
                }
            }
            let hasReply = messages.items.contains {
                $0.role == "assistant" && $0.runId == run.id && !$0.displayText.isEmpty
            }
            return HeaderActivity(runID: run.id, kind: hasReply ? .responding : .thinking)
        case "waiting_user":
            return HeaderActivity(runID: run.id, kind: .waiting, detailLabel: L10n.source("待回答"))
        case "cancelling":
            return HeaderActivity(runID: run.id, kind: .stopping, detailLabel: L10n.text("cloud.run.stopping"))
        case "succeeded":
            return HeaderActivity(runID: run.id, kind: .succeeded)
        case "failed":
            return HeaderActivity(runID: run.id, kind: .failed)
        case "cancelled":
            return HeaderActivity(runID: run.id, kind: .cancelled)
        default:
            return HeaderActivity(runID: run.id, kind: .idle)
        }
    }
}

/// Use user-facing descriptions for feedback and keep protocol diagnostics in logs.
func cloudUserMessage(_ error: Error, fallback: String = "cloud.action.failed") -> String {
    if error is CloudFileError || error is RemoteSessionServiceError { return error.localizedDescription }
    guard let api = error as? RemoteAPIError else { return L10n.text(fallback) }
    switch api {
    case .transport: return api.localizedDescription
    case .server(429, _, _, _): return L10n.source("请求过于频繁，请稍后重试。")
    case .server(401, _, _, _): return L10n.text("login.session.expired")
    case .server(422, 48023, _, _): return L10n.text("cloud.files.unusable")
    default: return L10n.text(fallback)
    }
}

extension CloudWorkspace {
    func shareRows(_ snapshot: CloudTaskSnapshot) -> [ConversationShareSelection] {
        let shareableRows = snapshot.conversationEntries.flatMap { entry -> [CloudTaskSnapshot.Row] in
            switch entry {
            case .user(let row): return [row]
            case .question: return []
            case .response(_, let runID, let sections, _):
                let run = runID == nil || runID == snapshot.run?.id ? snapshot.run : runID.flatMap { previousRuns[$0] }
                // The transcript keeps progress visible while running or when it ends
                // at a tool. Neither case has a final reply to share.
                guard run?.isTerminal != false, case .row = sections.last else { return [] }
                let start = CloudTaskSnapshot.answerStartIndex(in: sections)
                let visibleFiles = Set(CloudTaskSnapshot.turnDeliverables(in: sections).map(\.artifactVersionID))
                return sections[start...].compactMap {
                    guard case .row(var row) = $0 else { return nil }
                    row.files.removeAll { !visibleFiles.contains($0.artifactVersionID) }
                    return row
                }
            }
        }
        return shareableRows.compactMap { row in
            let item = row.item
            guard row.kind == .message, let id = item.messageId, let role = item.role,
                  role == "user" || (role == "assistant" && row.hasAnswerContent) else { return nil }
            let user = role == "user"
            let run = item.runId == snapshot.run?.id ? snapshot.run : item.runId.flatMap { previousRuns[$0] }
            let inputs = item.assets ?? []
            let originals = originalFiles[id] ?? []
            let inputFiles = inputs.compactMap { asset in
                originals.first { $0.assetId == asset.assetId && $0.version == asset.version && $0.sha256 == asset.sha256 }
            }
            func block(type: String, text: String? = nil, file: CloudTaskSnapshot.Item? = nil) -> RemoteContentBlock {
                RemoteContentBlock(blockId: file?.artifactVersionID, type: type, text: text, contentRef: nil,
                    toolCallId: nil, toolName: nil, display: nil, artifactId: file?.artifactId, artifactVersion: file?.version,
                    assetId: file?.assetId, assetVersion: file?.version, referenceMode: nil, version: file?.version,
                    intent: nil, name: file?.fileName, mimeType: file?.mimeType, sizeBytes: file?.sizeBytes,
                    availability: nil, reason: nil)
            }
            var blocks = item.displayText.isEmpty ? [] : [block(type: user ? "text" : "markdown", text: item.displayText)]
            blocks += inputFiles.map { block(type: "attachment", file: $0) }
            blocks += row.files.map { block(type: "artifact", file: $0) }
            let message = RemoteMessage(messageId: id, ordinal: item.firstSeq ?? "", revision: item.revision ?? "",
                runId: item.runId, commandId: nil, role: role, status: item.status ?? "", createdAt: item.createdAt ?? "",
                projectionVersion: nil, displayOrdinal: nil, blocks: blocks, contentState: "complete",
                contentUnavailableReason: nil, preview: item.displayText, originalContentBytes: nil, inputModel: nil)
            return ConversationShareSelection(id: id, messages: [message], isUser: user,
                eligible: !blocks.isEmpty && item.contentRef == nil && inputFiles.count == inputs.count &&
                    (user || (run ?? (item.runId == nil ? snapshot.run : nil))?.isTerminal == true))
        }
    }
}
