import Foundation
import Combine

enum FeedbackCategory: String, CaseIterable {
    case issue, suggestion
    case aiReport = "ai_report"
    var title: String {
        switch self {
        case .issue: return L10n.text("feedback.category.issue")
        case .suggestion: return L10n.text("feedback.category.suggestion")
        case .aiReport: return L10n.text("feedback.category.ai_report")
        }
    }
}

enum FeedbackLimits {
    static let content = 10_000
    static let images = 10
    static let imageBytes = 5 * 1024 * 1024
    static let totalImageBytes = 20 * 1024 * 1024
    static let logBytes = 50 * 1024 * 1024
}

enum FeedbackFailure: String, Error, LocalizedError {
    case invalid, login, accountChanged, rateLimited, failed, offline, timeout
    case imageCount, imageSize, imageTotal, imageType, imageRead, pickerUnavailable
    case logsSize, logsFailed, textLimit
    var errorDescription: String? {
        switch self {
        case .pickerUnavailable: return L10n.text("feedback.error.pickerUnavailable")
        case .invalid: return L10n.text("feedback.error.invalid")
        case .login: return L10n.text("feedback.error.login")
        case .accountChanged: return L10n.text("feedback.error.accountChanged")
        case .rateLimited: return L10n.text("feedback.error.rateLimited")
        case .failed: return L10n.text("feedback.error.failed")
        case .offline: return L10n.text("feedback.error.offline")
        case .timeout: return L10n.text("feedback.error.timeout")
        case .imageCount: return L10n.text("feedback.error.imageCount")
        case .imageSize: return L10n.text("feedback.error.imageSize")
        case .imageTotal: return L10n.text("feedback.error.imageTotal")
        case .imageType: return L10n.text("feedback.error.imageType")
        case .imageRead: return L10n.text("feedback.error.imageRead")
        case .logsSize: return L10n.text("feedback.error.logsSize")
        case .logsFailed: return L10n.text("feedback.error.logsFailed")
        case .textLimit: return L10n.text("feedback.error.textLimit")
        }
    }
}

struct FeedbackImage: Identifiable, Equatable {
    let id: UUID
    let data: Data
    let mimeType: String
    let thumbnail: Data
    init(id: UUID = UUID(), data: Data, mimeType: String, thumbnail: Data = Data()) {
        self.id = id; self.data = data; self.mimeType = mimeType; self.thumbnail = thumbnail
    }
    var fileExtension: String {
        switch mimeType {
        case "image/png": return "png"
        case "image/gif": return "gif"
        case "image/webp": return "webp"
        default: return "jpg"
        }
    }
    static func mimeType(for data: Data) -> String? {
        let bytes = Array(data.prefix(12))
        if bytes.starts(with: [137,80,78,71,13,10,26,10]) { return "image/png" }
        if bytes.starts(with: [255,216,255]) { return "image/jpeg" }
        if data.prefix(6) == Data("GIF87a".utf8) || data.prefix(6) == Data("GIF89a".utf8) { return "image/gif" }
        if bytes.count == 12, data.prefix(4) == Data("RIFF".utf8), data[8..<12] == Data("WEBP".utf8) { return "image/webp" }
        return nil
    }
}

struct FeedbackDraft: Equatable {
    var requestID = UUID().uuidString.lowercased()
    var category: FeedbackCategory = .issue
    var content = ""
    var includeLogs = true
    var images: [FeedbackImage] = []
    var hasContent: Bool { !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty }
    func validate() throws {
        guard UUID(uuidString: requestID) != nil,
              !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw FeedbackFailure.invalid }
        guard content.utf16.count <= FeedbackLimits.content else { throw FeedbackFailure.textLimit }
        try Self.validateImages(images)
    }
    static func validateImages(_ images: [FeedbackImage]) throws {
        guard images.count <= FeedbackLimits.images else { throw FeedbackFailure.imageCount }
        for image in images {
            guard !image.data.isEmpty else { throw FeedbackFailure.imageRead }
            guard image.data.count <= FeedbackLimits.imageBytes else { throw FeedbackFailure.imageSize }
            guard FeedbackImage.mimeType(for: image.data) == image.mimeType else { throw FeedbackFailure.imageType }
        }
        guard images.reduce(0, { $0 + $1.data.count }) <= FeedbackLimits.totalImageBytes else { throw FeedbackFailure.imageTotal }
    }
}

@MainActor protocol FeedbackSubmitting {
    func submit(_ draft: FeedbackDraft, user: LoginUser, stage: @escaping (FeedbackStage) -> Void) async throws -> Int64
}

enum FeedbackStage: String { case idle, preparing, logs, uploading }
struct FeedbackNotice: Identifiable {
    let id = UUID()
    let failure: FeedbackFailure
    var message: String { failure.localizedDescription }
}

@MainActor final class FeedbackViewModel: ObservableObject {
    @Published private(set) var draft = FeedbackDraft()
    @Published private(set) var stage: FeedbackStage = .idle
    @Published private(set) var notice: FeedbackNotice?
    @Published private(set) var submittedID: Int64?
    @Published private(set) var importID: UUID?
    private let service: FeedbackSubmitting
    private var task: Task<Void, Never>?
    private var generation = UUID()
    var isSubmitting: Bool { stage != .idle }
    var isBusy: Bool { isSubmitting || importID != nil }
    var canSubmit: Bool { !isBusy && submittedID == nil && !draft.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    init(service: FeedbackSubmitting) { self.service = service }

    private func change(_ edit: (inout FeedbackDraft) -> Void) {
        guard !isSubmitting, submittedID == nil else { return }
        var next = draft
        edit(&next)
        guard next != draft else { return }
        next.requestID = UUID().uuidString.lowercased()
        draft = next
        notice = nil
    }
    func setContent(_ value: String) {
        guard !isSubmitting else { return }
        if value.utf16.count > FeedbackLimits.content {
            var text = "", length = 0
            for character in value {
                let count = String(character).utf16.count
                guard length + count <= FeedbackLimits.content else { break }
                text.append(character); length += count
            }
            change { $0.content = text }
            report(.textLimit)
        } else { change { $0.content = value } }
    }
    func setCategory(_ value: FeedbackCategory) { change { $0.category = value } }
    func setIncludeLogs(_ value: Bool) { change { $0.includeLogs = value } }
    func removeImage(_ id: UUID) { change { $0.images.removeAll { $0.id == id } } }
    func beginImport() -> UUID? {
        guard !isBusy, submittedID == nil else { return nil }
        let id = UUID(); importID = id; notice = nil; return id
    }
    func finishImport(_ id: UUID, result: Result<[FeedbackImage], Error>) {
        guard importID == id else { return }
        importID = nil
        do {
            let images = try result.get()
            try FeedbackDraft.validateImages(draft.images + images)
            change { $0.images += images }
        } catch { report(error as? FeedbackFailure ?? .imageRead) }
    }
    func cancelImport() { importID = nil }
    func report(_ failure: FeedbackFailure) { notice = FeedbackNotice(failure: failure) }

    func submit(user: LoginUser?) {
        guard canSubmit else { return }
        guard let user else { report(.login); return }
        do { try draft.validate() } catch { report(error as? FeedbackFailure ?? .invalid); return }
        let snapshot = draft, stamp = generation
        let analytics = AppAnalytics.begin(.feedback, [.category: draft.category.rawValue,
            .imageCount: String(draft.images.count), .includeLogs: String(draft.includeLogs)])
        notice = nil; stage = .preparing
        task = Task { [weak self, service] in
            do {
                let id = try await service.submit(snapshot, user: user) { [weak self] stage in
                    guard let self, self.generation == stamp else { return }
                    self.stage = stage
                }
                guard let self, self.generation == stamp, !Task.isCancelled else { return }
                analytics.record(stage: "end", outcome: "success")
                self.submittedID = id
            } catch {
                guard let self, self.generation == stamp, !Task.isCancelled else { return }
                let failure = error as? FeedbackFailure ?? .failed
                analytics.record(stage: "end", outcome: "failed", fields: [.reasonCode: failure.rawValue])
                if failure == .accountChanged { self.accountChanged(); return }
                self.report(failure)
            }
            guard let self, self.generation == stamp else { return }
            self.stage = .idle; self.task = nil
        }
    }
    func cancel() { generation = UUID(); task?.cancel(); task = nil; stage = .idle; importID = nil }
    func accountChanged() { cancel(); draft = FeedbackDraft(); submittedID = nil; report(.accountChanged) }
}
