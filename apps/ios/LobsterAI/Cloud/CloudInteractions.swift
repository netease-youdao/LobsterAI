import Foundation

struct CloudNextOptions: Decodable {
    var imageGeneration: CloudCatalog.ImageGeneration?
    var unavailablePresets: [CloudCatalog.UnavailablePreset]?
    var inputPolicy: CloudCatalog.InputPolicy?
    let models: [CloudCatalog.Model]
    let selectableSkills: [CloudCatalog.Skill]
}

struct CloudControl: Codable {
    enum Kind: String, Codable { case cancel, answer, delete }
    struct Answer: Codable {
        let text: String?
        let optionIds: [String]?
    }
    struct Body: Codable {
        let commandId, expectedVersion: String
        let answer: Answer?
    }
    struct Receipt: Decodable {
        let commandId, kind, taskId, status: String
    }
    let kind: Kind
    let task: CloudTaskSummary
    let target: String
    let body: Body
    var route: String {
        switch kind {
        case .cancel: return "runs/" + target + "/cancel"
        case .delete: return "tasks/" + target + "/delete"
        case .answer: return "questions/" + target + "/answer"
        }
    }
}

extension CloudTaskSnapshot {
    func toolPrecedesAnsweredQuestion(at index: Int, in entries: [ConversationEntry]) -> Bool {
        guard index > 0, entries.indices.contains(index),
              case .question(let question) = entries[index], question.item.isAnsweredQuestion,
              case .response(_, let runID?, let sections, _) = entries[index - 1],
              runID == question.item.runId, case .activity(_, let steps) = sections.last,
              case .tool = steps.last else { return false }
        return true
    }

    func canAnswer(_ question: Item) -> Bool {
        guard let run, run.status == "waiting_user", run.id == question.runId,
              let id = question.questionId, let version = question.version else { return false }
        return questions.items.contains {
            $0.questionId == id && $0.version == version && $0.runId == run.id && $0.isAnswerable
        }
    }
}

extension CloudTaskSnapshot.Item {
    // Cloud questions carry the image quote as prose. Only shorten the known quote format.
    private static let imageQuote = try? NSRegularExpression(
        pattern: #"^是否使用\s*(.+?)\s*生成一张\s*[^？?\n]+图片[？?]\s*本次最多使用\s*(\d+(?:\.\d+)?)\s*积分。?[ \t]*(?:$|[\r\n])"#
    )

    var isAnsweredQuestion: Bool { status == "answered" }

    var answeredQuestionSummary: String? {
        guard isAnsweredQuestion else { return nil }
        let header = (prompt ?? "").prefix(256).trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "**", with: "")
        if let match = Self.imageQuote?.firstMatch(in: header, range: NSRange(header.startIndex..., in: header)),
           let model = Range(match.range(at: 1), in: header),
           let credits = Range(match.range(at: 2), in: header) {
            return L10n.text("cloud.answer.imageQuote", String(header[model]), String(header[credits]))
        }
        return header.isEmpty ? L10n.text("cloud.history.questions") : String(header.prefix { !$0.isNewline })
    }

    func makeAnswer(text: String, selected: Set<String>) -> CloudControl.Answer? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !selected.isEmpty,
              text.isEmpty || inputPolicy?.allowText != false,
              selected.count <= 1 || inputPolicy?.multiple != false,
              selected.isSubset(of: (options ?? []).map(\.id)) else { return nil }
        return .init(text: text.isEmpty ? nil : text, optionIds: selected.isEmpty ? nil : selected.sorted())
    }
}

extension CloudWorkspace {
    func loadNextOptions(for task: CloudTaskSummary) {
        struct Detail: Decodable {
            let inputPolicy: CloudCatalog.InputPolicy?
            let version: String
            let nextRunOptions: CloudNextOptions?
            let run: CloudTaskSnapshot.Run?

            private enum CodingKeys: String, CodingKey { case version, nextRunOptions, run, inputPolicy }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                inputPolicy = try c.decodeIfPresent(CloudCatalog.InputPolicy.self, forKey: .inputPolicy)
                version = try c.decode(String.self, forKey: .version)
                nextRunOptions = try c.decodeIfPresent(CloudNextOptions.self, forKey: .nextRunOptions)
                run = try? c.decodeIfPresent(CloudTaskSnapshot.Run.self, forKey: .run)
            }
        }
        if optionsTaskID != task.id {
            nextOptions = nil
            optionsTaskID = task.id
            optionsVersion = nil
        }
        guard capabilities?.features.turnSelection == true || capabilities?.features.uploadTargetPolicy == true || capabilities?.features.imageGeneration == true, task.recoveryAllowsFollowup else {
            optionsVersion = nil
            nextOptions = nil
            return
        }
        // Keep the same task's choices visible while fetching its new version.
        // Only a matching response can authorize them for the next send.
        read("tasks/" + task.id, query: turnUsageQuery) { (result: Result<Detail, RemoteAPIError>) in
            guard self.openedTask?.id == task.id, self.snapshot?.task.version == task.version else { return }
            if case .success(let detail) = result, detail.version == task.version {
                self.nextImageAvailable = detail.nextRunOptions?.imageGeneration?.available == true
                self.optionsVersion = detail.version
                self.taskInputPolicy = detail.nextRunOptions?.inputPolicy ?? detail.inputPolicy
                self.nextOptions = self.capabilities?.features.turnSelection == true ? detail.nextRunOptions : nil
                if let run = detail.run, let usage = run.turnUsage {
                    self.recordTurnUsage(usage, for: run.id, taskID: task.id, runIsTerminal: run.isTerminal)
                }
            }
        }
    }

    var followupFilePolicy: CloudCatalog.InputPolicy? {
        guard capabilities?.features.fileUpload == true else { return nil }
        if capabilities?.features.uploadTargetPolicy == true {
            guard let task = snapshot?.task, task.id == optionsTaskID, task.version == optionsVersion else { return nil }
            return taskInputPolicy
        }
        guard let limits = capabilities?.limits,
              let count = limits.maxInputFiles, count > 0,
              let file = limits.maxFileBytes, let total = limits.maxInputBytes,
              (Int64(file) ?? 0) > 0, (Int64(total) ?? 0) > 0 else { return nil }
        return .init(maxInputFiles: count, maxFileBytes: file, maxInputBytes: total)
    }

    func sendFollowup(for task: CloudTaskSummary, text: String, model: CloudCatalog.Model?, skills: Set<CloudCatalog.Skill>,
                      files: [RemoteUploadAttachment], draftID: UUID, requestID: UUID, analytics: AnalyticsOperation? = nil, isCurrent: @escaping () -> Bool,
                      progress: @escaping (Int, Int) -> Void, completion: @escaping (Result<Void, Error>) -> Void) {
        let identity = identityGeneration
        func canContinue() -> Bool {
            guard identityGeneration == identity, isCurrent(), openedTask?.id == task.id,
                  snapshot?.task.id == task.id, snapshot?.task.version == task.version,
                  snapshot?.canSendFollowup == true, !sending, !hasPendingTurn, pendingControl == nil else { return false }
            if model == nil && skills.isEmpty { return true }
            guard capabilities?.features.turnSelection == true else { return false }
            guard optionsTaskID == task.id, optionsVersion == task.version else {
                loadNextOptions(for: task)
                return false
            }
            return (model.map { $0.matchingSelection(in: nextOptions?.models ?? []) != nil } ?? true)
                && skills.isSubset(of: Set(nextOptions?.selectableSkills ?? []))
        }
        func send(_ assets: [CloudInput.Asset]) {
            guard canContinue(), assets.isEmpty || followupFilePolicy != nil else {
                completion(.failure(CloudFileError.taskChanged)); return
            }
            let request = CloudTurnRequest(requestId: requestID.uuidString.lowercased(), catalogVersion: nil, expert: nil,
                model: model.map { .init(modelRef: $0.modelRef, version: $0.version) }, expectedVersion: task.version,
                input: .init(text: text, assets: assets, preferredSkills: skills.isEmpty ? nil : skills.sorted { $0.id < $1.id },
                             scheduleTimeZone: capabilities?.scheduleTimeZone()))
            let imageAvailable = capabilities?.features.imageGeneration == true && optionsTaskID == task.id &&
                optionsVersion == task.version && nextImageAvailable
            if submit(CloudPendingTurn(supportsImageGeneration: imageAvailable, taskID: task.id, request: request), analytics: analytics) { completion(.success(())) }
            else { completion(.failure(CloudFileError.taskChanged)) }
        }
        guard canContinue(), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty else {
            files.forEach { $0.cleanup() }; completion(.failure(CloudFileError.taskChanged)); return
        }
        if files.isEmpty { send([]); return }
        guard let policy = followupFilePolicy else {
            files.forEach { $0.cleanup() }; completion(.failure(CloudFileError.taskChanged)); return
        }
        upload(files, draftID: draftID, policy: policy, taskID: task.id, progress: progress) { result in
            switch result {
            case .success(let assets): send(assets)
            case .failure(let error): completion(.failure(error))
            }
        }
    }

    func control(_ kind: CloudControl.Kind, question: CloudTaskSnapshot.Item? = nil, answer: CloudControl.Answer? = nil) {
        guard !sending, !hasPendingTurn, pendingControl == nil, let base = snapshot, base.task.id == openedTask?.id else { return }
        let target: String
        let version: String
        switch kind {
        case .cancel:
            guard let run = base.run, !detailLoading, !run.isTerminal, run.status != "cancelling" else { return }
            target = run.id; version = run.version
        case .delete:
            guard base.run?.isTerminal != false else { return }
            target = base.task.id; version = base.task.version
        case .answer:
            guard permitsAISharing, !detailLoading, let question, base.canAnswer(question),
                  let id = question.questionId, let revision = question.version, let answer,
                  !((answer.text ?? "").isEmpty && (answer.optionIds ?? []).isEmpty) else { return }
            target = id; version = revision
        }
        submitControl(kind, task: base.task, target: target, version: version, answer: answer)
    }

    func listDeletionReason(id: String, version: String) -> String? {
        guard let row = tasks.first(where: { $0.id == id }), row.version == version,
              Self.validID(id) else { return L10n.text("cloud.turn.changed") }
        if let status = row.run?.status, !["succeeded", "failed", "cancelled"].contains(status) {
            return L10n.source("任务仍在运行，请稍后再试。")
        }
        if sending || hasPendingTurn || pendingControl != nil { return L10n.text("cloud.picker.serviceHint") }
        return nil
    }

    func deleteFromList(id: String, version: String) {
        guard listDeletionReason(id: id, version: version) == nil,
              let task = tasks.first(where: { $0.id == id }) else { return }
        if task.run != nil {
            submitControl(.delete, task: task, target: id, version: version, answer: nil)
            return
        }
        // Older list responses omit run state. Read the task without opening its conversation.
        writeError = nil
        read("tasks/" + id) { (result: Result<CloudTaskSummary, RemoteAPIError>) in
            switch result {
            case .success(let detail):
                guard detail.id == id, detail.version == version,
                      self.listDeletionReason(id: id, version: version) == nil else {
                    self.writeError = L10n.text("cloud.turn.changed")
                    self.loadTasks()
                    return
                }
                if let run = detail.run, !["succeeded", "failed", "cancelled"].contains(run.status) {
                    self.writeError = L10n.source("任务仍在运行，请稍后再试。")
                    return
                }
                self.submitControl(.delete, task: detail, target: id, version: version, answer: nil)
            case .failure(let error): self.writeError = cloudUserMessage(error)
            }
        }
    }

    private func submitControl(_ kind: CloudControl.Kind, task: CloudTaskSummary, target: String,
                               version: String, answer: CloudControl.Answer?) {
        guard Self.validID(target) else { return }
        let control = CloudControl(kind: kind, task: task, target: target,
                                  body: .init(commandId: UUID().uuidString.lowercased(), expectedVersion: version, answer: answer))
        let analytics = AppAnalytics.beginUserAction(.conversation, [.page: "cloud_conversation",
            .operation: kind == .cancel ? "cancel_run" : kind.rawValue])
        do {
            try JSONEncoder().encode(control).write(to: journalURL().appendingPathExtension("command"),
                                                     options: [.atomic, .completeFileProtection])
            pendingControl = control
            resolveControl(recover: false, analytics: analytics)
        } catch {
            analytics.fail(error)
            writeError = cloudUserMessage(error)
        }
    }

    // A delete receipt remains readable after the server revokes access to the task.
    func restoreJournalFiles(journal: URL) {
        let prefix = journal.lastPathComponent + ".delete-"
        let files = (try? FileManager.default.contentsOfDirectory(at: journal.deletingLastPathComponent(),
            includingPropertiesForKeys: nil)) ?? []
        // Older builds wrote upload request IDs for drafts that never survived a relaunch.
        let uploadPrefix = journal.lastPathComponent + ".upload-"
        for file in files where file.lastPathComponent.hasPrefix(uploadPrefix) {
            let suffix = file.lastPathComponent.dropFirst(uploadPrefix.count)
            if suffix.count == 64 && suffix.allSatisfy({ $0.isHexDigit }) { try? FileManager.default.removeItem(at: file) }
        }
        for file in files where file.lastPathComponent.hasPrefix(prefix) {
            guard let data = try? Data(contentsOf: file),
                  let control = try? JSONDecoder().decode(CloudControl.self, from: data),
                  control.kind == .delete, UUID(uuidString: control.body.commandId) != nil,
                  file.lastPathComponent == prefix + control.body.commandId else { continue }
            checkDelete(control, journal: file)
        }
    }

    private func checkDelete(_ control: CloudControl, journal: URL, attempt: Int = 0) {
        let id = control.body.commandId
        guard deleteChecks[id] == nil else { return }
        let identity = identityGeneration
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.identityGeneration == identity else { return }
            self.read("commands/" + id) { (result: Result<CloudControl.Receipt, RemoteAPIError>) in
                self.deleteChecks.removeValue(forKey: id)
                if case .success(let receipt) = result, receipt.commandId == id,
                   receipt.kind == "delete", receipt.taskId == control.task.id, receipt.status == "applied" {
                    try? FileManager.default.removeItem(at: journal)
                } else if attempt < 7 {
                    self.checkDelete(control, journal: journal, attempt: attempt + 1)
                }
            }
        }
        deleteChecks[id] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + min(60, pow(2, Double(attempt))), execute: work)
    }

    func resolveControl(recover: Bool = true, replayIfMissing: Bool = true, automatically: Bool = false, analytics: AnalyticsUserAction? = nil) {
        guard !sending, let control = pendingControl, let url = try? journalURL().appendingPathExtension("command") else { return }
        guard control.kind != .answer || permitsAISharing else { return }
        sending = true
        if !automatically { writeError = nil }
        func clear() {
            do { try FileManager.default.removeItem(at: url); pendingControl = nil }
            catch { writeError = cloudUserMessage(error) }
        }
        func handle(_ result: Result<CloudControl.Receipt, RemoteAPIError>) {
            sending = false
            switch result {
            case .success(let receipt):
                guard receipt.commandId == control.body.commandId, receipt.taskId == control.task.id,
                      receipt.kind == control.kind.rawValue else {
                    analytics?.finish(outcome: "failed", reason: "receipt_mismatch")
                    writeError = RemoteAPIError.invalidResponse.localizedDescription; return
                }
                analytics?.finish(outcome: ["applied", "accepted", "rejected"].contains(receipt.status) ? receipt.status : "unconfirmed")
                writeError = nil
                if control.kind == .delete && receipt.status == "accepted" {
                    let journal = url.deletingPathExtension().appendingPathExtension("delete-" + control.body.commandId)
                    do {
                        try FileManager.default.moveItem(at: url, to: journal)
                        pendingControl = nil
                        checkDelete(control, journal: journal)
                    } catch { writeError = cloudUserMessage(error) }
                    retireTask(control.task.id)
                } else {
                    // An accepted stop is now owned by the run. Its snapshot reports
                    // cancelling until completion; other tasks can already be created.
                    if ["applied", "rejected"].contains(receipt.status)
                        || (control.kind == .cancel && receipt.status == "accepted") { clear() }
                    if control.kind == .delete && receipt.status == "applied" { retireTask(control.task.id) }
                    else if openedTask?.id == control.task.id { open(control.task) }
                }
            case .failure(let error):
                analytics?.fail(error)
                if case .server(let status, let code, _, _) = error, [400, 403, 404, 409, 413].contains(status), code != -1 { clear() }
                if control.kind == .delete, case .server(409, let code, _, _) = error {
                    writeError = code == 48016 ? L10n.source("任务仍在运行，请稍后再试。") : L10n.text("cloud.turn.changed")
                    loadTasks()
                    if openedTask?.id == control.task.id { open(control.task) }
                } else if case .server(409, let code, _, _) = error, [48014, 48027, 48028].contains(code),
                   openedTask?.id == control.task.id {
                    writeError = L10n.text(code == 48028 ? "cloud.answer.changed" : "cloud.turn.changed")
                    open(control.task)
                } else { writeError = cloudUserMessage(error) }
            }
        }
        func post() {
            authorized({ api, token, headers, reply in
                api.post(path: "/api/cloud/v1/" + control.route, body: control.body, accessToken: token,
                         additionalHeaders: headers, completion: reply)
            }, completion: handle)
        }
        if recover {
            read("commands/" + control.body.commandId) { (result: Result<CloudControl.Receipt, RemoteAPIError>) in
                switch result {
                case .failure(.server(404, 48012, _, _)) where replayIfMissing: post()
                case .failure(let error):
                    // A failed receipt lookup does not establish whether the command was accepted.
                    self.sending = false
                    if replayIfMissing { self.writeError = cloudUserMessage(error) }
                case .success: handle(result)
                }
            }
        } else { post() }
    }
}

struct CloudImageOperation: Decodable, Identifiable {
    struct Page: Decodable { let items: [CloudImageOperation] }
    struct Quote: Decodable {
        struct Params: Decodable { let size, output_format: String; let n: Int }
        let prompt, maxCredits, expiresAt: String
        let params: Params
        let modelDisplayName: String?
    }
    struct Command: Encodable {
        let commandId = UUID().uuidString.lowercased()
        let expectedVersion: String
        let decision: String?
    }
    struct Submission {
        private(set) var isSending = false
        private var lastOperation: String?
        private var lastCommand: Command?

        mutating func begin(_ operation: CloudImageOperation, action: String) -> Command? {
            guard !isSending, operation.permits(action) else { return nil }
            let decision = action == "claim" ? nil : action
            if lastOperation != operation.id || lastCommand?.expectedVersion != operation.version ||
                lastCommand?.decision != decision {
                lastOperation = operation.id
                lastCommand = Command(expectedVersion: operation.version, decision: decision)
            }
            isSending = true
            return lastCommand
        }

        mutating func finish() { isSending = false }
    }
    struct Receipt: Decodable { let commandId, operationId: String }
    let billingStatus: String?
    let operationId, version, state, deliveryStatus: String
    let canCancel, canClaim: Bool
    let quote: Quote?
    var id: String { operationId }
    var quoteDeadline: Date? {
        guard state == "awaiting_confirmation", let quote else { return nil }
        return RemoteISO8601.date(from: quote.expiresAt)
    }
    func showsStatusCard(at now: Date) -> Bool {
        if canClaim || canCancel || billingStatus == "refunded" { return true }
        if state == "expired" || quoteDeadline.map({ $0 <= now }) == true { return false }
        return state != "succeeded" || deliveryStatus != "ready"
    }
    var pending: Bool {
        ["awaiting_confirmation", "queued", "processing", "verifying"].contains(state)
            || (state == "succeeded" && deliveryStatus == "pending")
    }
    func permits(_ action: String, now: Date = Date()) -> Bool {
        switch action {
        case "approve", "decline":
            return state == "awaiting_confirmation" &&
                quote.flatMap { RemoteISO8601.date(from: $0.expiresAt) }.map { $0 > now } == true
        case "cancel": return canCancel
        case "claim": return canClaim
        default: return false
        }
    }
}

extension CloudWorkspace {
    func imageOperations(run: String, completion: @escaping (Result<CloudImageOperation.Page, RemoteAPIError>) -> Void) {
        guard Self.validID(run) else { completion(.failure(.invalidResponse)); return }
        read("runs/" + run + "/media-operations", completion: completion)
    }

    func submitImageCommand(run: String, operation: CloudImageOperation, command: CloudImageOperation.Command,
                            completion: @escaping (Result<CloudImageOperation.Receipt, RemoteAPIError>) -> Void) {
        guard command.decision != "approve" || permitsAISharing else { completion(.failure(.invalidConfiguration)); return }
        guard Self.validID(run), Self.validID(operation.id), command.expectedVersion == operation.version,
              operation.permits(command.decision ?? "claim") else {
            completion(.failure(.invalidResponse)); return
        }
        let claim = command.decision == nil
        let path = "/api/cloud/v1/runs/" + run + "/media-operations/" + operation.id + (claim ? "/deliveries" : "/decisions")
        authorized({ api, token, headers, reply in
            api.post(path: path, body: command, accessToken: token, additionalHeaders: headers, completion: reply)
        }) { (result: Result<CloudImageOperation.Receipt, RemoteAPIError>) in
            completion(result.flatMap { receipt in
                receipt.commandId == command.commandId && receipt.operationId == operation.id
                    ? .success(receipt) : .failure(.invalidResponse)
            })
        }
    }
}
