import Combine
import Foundation

struct ScheduleChatRequest: Encodable {
    let text, timeZone, language: String
    let previousText, context: String?
}

struct ScheduleInterpretation: Decodable {
    enum Action: String, Decodable { case create, clarify, unsupported, chat }
    let action: Action
    let prompt, title, question: String?
    let rule: ScheduleRule?
}

struct ScheduleEditorRoute: Identifiable {
    let id = UUID()
    let draft: ScheduleDraft
    var editing: CloudSchedule?
    var seed: String?
    var changed: CloudSchedule?
    var autoSubmit = false
}

/// The model may suggest a rule. Only a current user turn can authorize a write.
/// This object lives with one conversation, not in the cloud message history.
@MainActor final class ScheduleChat: ObservableObject {
    struct Line: Identifiable {
        let id = UUID()
        let text: String
        let user: Bool
    }
    struct Card: Identifiable {
        let id: String
        let title: String
        let rule: ScheduleRule
        let status: ScheduleStatus
        let next, model: String?
        let version: String
        init(_ plan: CloudSchedule) {
            id = plan.id
            title = plan.title
            rule = plan.rule
            status = plan.status
            next = plan.nextFireAt
            model = plan.model?.displayName
            version = plan.version
        }
        init?(_ receipt: ScheduleReceipt, draft: ScheduleDraft) {
            guard let status = receipt.status, let version = receipt.version,
                  let rule = draft.rule, receipt.resourceState != "deleted" else { return nil }
            id = receipt.scheduleId
            self.version = version
            self.status = ScheduleStatus(rawValue: status) ?? .unknown
            next = receipt.nextFireAt
            title = draft.effectiveTitle
            self.rule = rule
            model = draft.model?.displayName
        }
    }
    struct Review {
        let draft: ScheduleDraft
        let first: String
        let reason: String
        let warnings: [String]
    }
    private enum Question {
        case time(String), prompt(String), clarify(String)
    }
    enum Action { case edit, pause, resume, change(String) }
    @Published private(set) var lines: [Line] = []
    @Published private(set) var cards: [Card] = []
    @Published private(set) var busy = false
    @Published private(set) var revision = 0
    @Published private(set) var review: Review?
    @Published private(set) var fallback: ScheduleDraft?
    @Published var editor: ScheduleEditorRoute?
    private var question: Question?
    private var context: String?
    private var selectedModelRef: String?
    private var generation = UUID()
    private var identity: UUID?
    private var readiness: AnyCancellable?
    private weak var cloud: CloudWorkspace?
    let store: CloudScheduleStore
    private let ownsStore: Bool
    var active: Bool { !lines.isEmpty }
    var suggestsTimes: Bool { if case .time = question { return true }; return false }

    init(store: CloudScheduleStore? = nil) {
        ownsStore = store == nil
        self.store = store ?? CloudScheduleStore()
    }

    private static func management(_ text: String) -> (name: String, action: Action?)? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if ["查看我的定时任务", "查看定时任务", "列出我的定时任务", "我的定时任务", "show my schedules", "list schedules"].contains(value.lowercased()) {
            return ("", nil)
        }
        guard value.range(of: #"[?？“”\n]"#, options: .regularExpression) == nil else { return nil }
        for (prefix, action) in [("暂停定时任务", Action.pause), ("恢复定时任务", .resume), ("编辑定时任务", .edit)] {
            if value.hasPrefix(prefix) { return (String(value.dropFirst(prefix.count)), action) }
        }
        if value.hasPrefix("把定时任务"), let range = value.range(of: "改成") {
            return (String(value[..<range.lowerBound].dropFirst(5)), .change(String(value[range.lowerBound...])))
        }
        return nil
    }

    static func matches(_ text: String) -> Bool {
        management(text) != nil || ScheduleChatInput.matches(text)
    }

    static func refersToContext(_ text: String) -> Bool { ScheduleChatInput.refersToContext(text) }

    private func followup(_ text: String) -> Action? {
        guard cards.count == 1 else { return nil }
        switch text.lowercased() {
        case "暂停", "暂停任务", "暂停这个任务", "pause", "pause it": return .pause
        case "恢复", "恢复任务", "恢复这个任务", "resume", "resume it": return .resume
        case "编辑", "编辑任务", "edit": return .edit
        default:
            // A request like “改成表格” still belongs to the ordinary conversation.
            guard let now = store.clock?.now, let card = cards.first,
                  let draft = ScheduleDraft(rule: card.rule, now: now, copying: false),
                  ScheduleChatInput.changingTime(text, draft: draft, now: now) != nil else { return nil }
            return .change(text)
        }
    }

    func acceptsReply(_ text: String) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.matches(value) || followup(value) != nil { return true }
        guard question != nil || review != nil else { return false }
        if ["取消", "算了", "cancel"].contains(value.lowercased()) { return true }
        guard value.range(of: #"[?？]|如何|怎么|为什么|吗[。！]?$"#, options: .regularExpression) == nil else { return false }
        if case .time(let request) = question {
            return ScheduleChatInput.addingTime(value, to: request) != nil
                || value.range(of: #"^[0-9]{1,2}:[0-9]{2}$"#, options: .regularExpression) != nil
        }
        // A follow-up composer is also a normal chat. Avoid taking over an unrelated message.
        return question != nil && value.range(of: #"^(?:每天|明天|下周|今天|每周|每月|工作日|早上|上午|下午|晚上|提醒|整理|生成|帮我|给我|\d{1,2}[:点时]|every |tomorrow|summarize |remind )"#,
                                              options: [.regularExpression, .caseInsensitive]) != nil
    }

    func leave() {
        generation = UUID()
        readiness = nil
        busy = false
        question = nil
        review = nil
        fallback = nil
        context = nil
        selectedModelRef = nil
        lines = []
        cards = []
        editor = nil
        identity = nil
        if ownsStore { store.suspend(privacy: true) }
    }

    private func current(_ token: UUID) -> Bool {
        generation == token && identity == cloud?.identityGeneration && store.visible && store.supported
    }

    private func answer(_ text: String) {
        lines.append(Line(text: text, user: false))
        busy = false
        revision += 1
    }

    func cancelReview() {
        review = nil
        question = nil
        context = nil
        fallback = nil
        answer(L10n.text("cloud.schedule.chat.cancelled"))
    }

    func submit(_ text: String, cloud: CloudWorkspace, context: String? = nil, model: CloudCatalog.Model? = nil) {
        let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty, !busy else { return }
        if let identity, identity != cloud.identityGeneration { leave() }
        self.cloud = cloud
        identity = cloud.identityGeneration
        lines.append(Line(text: input, user: true))
        if (review != nil || question != nil) && ["取消", "算了", "cancel"].contains(input.lowercased()) {
            cancelReview()
            return
        }
        if question == nil || Self.matches(input) {
            self.context = context
            selectedModelRef = model?.modelRef ?? cloud.model?.modelRef
        }
        review = nil
        fallback = nil
        busy = true
        revision += 1
        generation = UUID()
        let token = generation
        if !store.visible || !store.supported || store.failure != nil {
            store.enter(cloud, prefetchResults: false)
        }
        // The normal chat can start before the schedule list has ever been opened.
        if store.loading {
            readiness = store.$loading.dropFirst().filter { !$0 }.first().receive(on: DispatchQueue.main).sink { [weak self] _ in
                self?.process(input, token: token)
            }
        } else {
            process(input, token: token)
        }
    }

    private func process(_ input: String, token: UUID) {
        guard generation == token, let cloud, identity == cloud.identityGeneration else { return }
        guard current(token), store.canShowList, store.failure == nil, let now = store.clock?.now else {
            answer(store.failure ?? L10n.text("cloud.schedule.unavailable")); return
        }
        if let (name, action) = Self.management(input) {
            question = nil
            let target = name.trimmingCharacters(in: .whitespacesAndNewlines)
            cards = store.plans.filter { target.isEmpty || $0.title == target }.map(Card.init)
            if let action, !target.isEmpty, cards.count == 1 { perform(action, on: cards[0]); return }
            answer(L10n.text(cards.isEmpty ? "cloud.schedule.chat.noMatch" : "cloud.schedule.chat.list"))
            return
        }
        if let action = followup(input), let card = cards.first {
            perform(action, on: card)
            return
        }
        var request = input
        var previous: String?
        if !Self.matches(input), let question {
            switch question {
            case .time(let old): previous = old; request = ScheduleChatInput.addingTime(input, to: old) ?? input
            case .prompt(let old): previous = old; request = old + " " + input
            case .clarify(let old): previous = old
            }
        }
        question = nil
        cards = []
        var base = ScheduleDraft(now: now, mode: store.mode)
        if let selected = store.mode?.scheduleModel(for: selectedModelRef) { base.model = selected }
        let draft = ScheduleChatInput.parse(request, now: now, base: base)
        let contextual = Self.refersToContext(request) || (context != nil && previous.map(Self.refersToContext) == true)
        if contextual && context == nil {
            answer(L10n.text("cloud.schedule.chat.noContext"))
        } else if !contextual, draft.timeIssue == nil, draft.rule != nil {
            if draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                question = .prompt(request)
                answer(L10n.text("cloud.schedule.chat.askPrompt"))
            } else {
                prepare(draft, token: token)
            }
        } else if !contextual, ScheduleChatInput.addingTime("08:00", to: request) != nil {
            question = .time(request)
            answer(L10n.text("cloud.schedule.chat.askTime"))
        } else if store.policy?.supportsDialogInterpretation == true {
            interpret(input, previous: previous, base: base, original: draft, context: contextual ? context : nil, token: token)
        } else {
            fallback = draft
            answer(L10n.text(contextual ? "cloud.schedule.chat.noContext" : "cloud.schedule.chat.rephrase"))
        }
    }

    private func interpret(_ text: String, previous: String?, base: ScheduleDraft, original: ScheduleDraft,
                           context: String?, token: UUID) {
        let request = ScheduleChatRequest(text: text, timeZone: base.timeZone, language: L10n.language == .english ? "en" : "zh",
                                          previousText: previous, context: context)
        store.interpret(request) { [weak self] result in
            guard let self, self.current(token) else { return }
            guard case .success(let value) = result else {
                self.fallback = original
                if case .failure(let error) = result { self.answer(error.scheduleMessage) }
                return
            }
            switch value.action {
            case .clarify:
                self.question = .clarify(previous ?? text)
                self.answer(value.question ?? L10n.text("cloud.schedule.chat.rephrase"))
            case .unsupported, .chat:
                self.fallback = original
                self.answer(L10n.text("cloud.schedule.chat.rephrase"))
            case .create:
                var command = ScheduleCommand()
                command.title = value.title
                command.prompt = value.prompt
                command.rule = value.rule
                guard let now = self.store.clock?.now, value.rule?.timeZone == base.timeZone,
                      var draft = ScheduleDraft(recovering: command, now: now, mode: self.store.mode),
                      draft.rule == value.rule else {
                    self.answer(L10n.text("cloud.schedule.chat.rephrase")); return
                }
                draft.model = base.model
                draft.original = text
                self.prepare(draft, token: token, needsReview: true)
            }
        }
    }

    private func prepare(_ draft: ScheduleDraft, target: CloudSchedule? = nil, token: UUID,
                         needsReview: Bool = false, approved: String? = nil) {
        guard current(token) else { return }
        guard store.allowsActivation else { answer(store.activationMessage ?? L10n.text("cloud.schedule.readOnly")); return }
        guard !store.locked(target?.id) else { answer(L10n.text("cloud.schedule.pending")); return }
        guard let rule = draft.rule, draft.timeIssue == nil,
              draft.validation(policy: store.policy, mode: store.mode) == nil else {
            if target == nil { fallback = draft }
            answer(draft.validation(policy: store.policy, mode: store.mode) ?? L10n.text("cloud.schedule.chat.rephrase"))
            return
        }
        let duplicate = target == nil && store.plans.contains { plan in
            plan.rule == rule && (plan.title == draft.effectiveTitle || plan.promptPreview == draft.prompt || plan.prompt == draft.prompt)
        }
        if target == nil && store.plans.count >= (store.policy?.maxSchedules ?? 20) {
            answer(L10n.text("cloud.schedule.limit")); return
        }
        store.preview(rule) { [weak self] result in
            guard let self, self.current(token) else { return }
            switch result {
            case .failure(let error):
                if target == nil { self.fallback = draft }
                self.answer(error.scheduleMessage)
            case .success(let preview):
                guard let first = preview.fireTimes.first, let now = self.store.clock?.now,
                      let date = ScheduleClock.parse(first), date > now else {
                    self.answer(L10n.text("cloud.schedule.previewChanged")); return
                }
                let sensitive = ScheduleChatInput.requiresConfirmation(draft.prompt)
                    || ScheduleChatInput.requiresConfirmation(draft.original ?? "")
                if target == nil && (approved != nil || duplicate || needsReview || sensitive || !preview.warnings.isEmpty),
                   approved != first {
                    let reason = approved != nil ? L10n.text("cloud.schedule.previewChanged")
                        : duplicate ? L10n.text("cloud.schedule.chat.duplicate") : L10n.text("cloud.schedule.chat.confirm")
                    self.review = Review(draft: draft, first: first, reason: reason, warnings: preview.warnings)
                    self.answer(reason)
                    return
                }
                guard let model = self.store.mode?.scheduleModel(for: draft.model?.modelRef),
                      let version = self.store.catalog?.catalogVersion else {
                    self.answer(L10n.text("cloud.schedule.catalogUnavailable")); return
                }
                var command = ScheduleCommand()
                command.title = draft.effectiveTitle
                command.prompt = draft.prompt
                command.rule = rule
                command.model = .init(modelRef: model.modelRef, version: model.version)
                command.catalogVersion = version
                command.confirmedNextFireAt = first
                self.send(ScheduleIntent(operation: target == nil ? .create : .update, target: target, command: command),
                          draft: draft, token: token)
            }
        }
    }

    func confirm() {
        guard let review, !busy, current(generation) else { return }
        self.review = nil
        busy = true
        prepare(review.draft, token: generation, approved: review.first)
    }

    func openForm(_ draft: ScheduleDraft) {
        guard !busy, current(generation) else { return }
        editor = ScheduleEditorRoute(draft: draft)
    }

    func editorClosed(_ receipt: ScheduleReceipt?) {
        editor = nil
        guard let receipt, current(generation) else { return }
        review = nil
        fallback = nil
        busy = true
        let token = generation
        store.getDetail(receipt.scheduleId) { [weak self] result in
            guard let self, self.current(token) else { return }
            if case .success(let plan) = result { self.cards = [Card(plan)] }
            else { self.cards = [] }
            self.answer(L10n.text("cloud.schedule.applied"))
        }
    }

    func checked(_ resolution: ScheduleResolution) {
        guard current(generation) else { return }
        if let receipt = resolution.receipt, receipt.resourceState != "deleted" {
            editorClosed(receipt)
        } else {
            answer(L10n.text("cloud.schedule.closed"))
        }
    }

    func act(_ action: Action, on card: Card) {
        guard !busy, current(generation) else { return }
        busy = true
        perform(action, on: card)
    }

    private func perform(_ action: Action, on card: Card) {
        let token = generation
        store.getDetail(card.id) { [weak self] result in
            guard let self, self.current(token) else { return }
            guard case .success(let plan) = result else {
                if case .failure(let error) = result {
                    self.cards = []
                    self.answer(error.scheduleMessage)
                    self.store.refresh()
                }
                return
            }
            self.cards = [Card(plan)]
            guard card.version == plan.version, let now = self.store.clock?.now,
                  let draft = ScheduleDraft(detail: plan, now: now, copying: false) else {
                self.answer(L10n.text("cloud.schedule.conflict")); return
            }
            if case .edit = action {
                self.busy = false
                self.editor = ScheduleEditorRoute(draft: draft, editing: plan)
                return
            }
            if case .pause = action, plan.status == .active {
                self.send(ScheduleIntent(operation: .pause, target: plan, command: ScheduleCommand()), draft: draft, token: token)
                return
            }
            guard !plan.requiresAttention, plan.status != .finished else {
                self.answer(L10n.text("cloud.schedule.resumeConfigurationUnavailable")); return
            }
            switch action {
            case .change(let input):
                guard let changed = ScheduleChatInput.changingTime(input, draft: draft, now: now) else {
                    self.answer(L10n.text("cloud.schedule.chat.rephrase")); return
                }
                self.prepare(changed, target: plan, token: token)
            case .resume where plan.status == .paused && plan.lastOccurrence?.unknownState != true:
                self.store.preview(plan.rule) { [weak self] result in
                    guard let self, self.current(token) else { return }
                    guard case .success(let preview) = result, let first = preview.fireTimes.first else {
                        if case .failure(let error) = result { self.answer(error.scheduleMessage) }
                        else { self.answer(L10n.text("cloud.schedule.previewChanged")) }
                        return
                    }
                    var body = ScheduleCommand()
                    body.confirmedNextFireAt = first
                    self.send(ScheduleIntent(operation: .resume, target: plan, command: body), draft: draft, token: token)
                }
            default: self.answer(L10n.text("cloud.schedule.conflict"))
            }
        }
    }

    private func send(_ intent: ScheduleIntent, draft: ScheduleDraft, token: UUID) {
        guard current(token) else { return }
        store.send(intent) { [weak self] result in
            guard let self, self.current(token) else { return }
            switch result {
            case .success(let receipt):
                guard let card = Card(receipt, draft: draft) else {
                    self.answer(L10n.text("cloud.schedule.unavailable")); return
                }
                self.cards = [card]
                self.context = nil
                self.answer(L10n.text(intent.operation == .create ? "cloud.schedule.chat.created" : "cloud.schedule.chat.updated"))
            case .failure(let error):
                if self.store.locked(intent.scheduleId) {
                    self.answer(L10n.text("cloud.schedule.pending"))
                } else {
                    if intent.operation == .create { self.fallback = draft }
                    self.answer(error.scheduleMessage)
                }
            }
        }
    }
}
