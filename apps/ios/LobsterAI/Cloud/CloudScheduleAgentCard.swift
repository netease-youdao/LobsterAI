import SwiftUI

/// The tool's structured result is independent of any text written by the assistant.
/// An unknown future card must not prevent opening the rest of a conversation.
struct ScheduleAgentEnvelope: Decodable {
    let result: ScheduleAgentResult?
    init(from decoder: Decoder) throws { result = try? ScheduleAgentResult(from: decoder) }
    init(_ result: ScheduleAgentResult) { self.result = result }
}

struct ScheduleAgentResult: Decodable {
    enum Action: String, Decodable { case review, created, applied, cancelled, detail, list }
    enum Operation: String, Decodable {
        case create, update, pause, resume, delete, get, list
        case run = "run_now"

        var tool: String { self == .run ? "schedule_run" : "schedule_" + rawValue }
        var label: String {
            switch self {
            case .create: return L10n.text("cloud.schedule.create")
            case .update: return L10n.text("cloud.schedule.save")
            case .pause: return L10n.text("cloud.schedule.pause")
            case .resume: return L10n.text("cloud.schedule.resume")
            case .delete: return L10n.text("cloud.schedule.delete")
            case .run: return L10n.text("cloud.schedule.runOnce")
            case .get, .list: return L10n.text("cloud.schedule.title")
            }
        }
    }
    struct Model: Decodable { let displayName, modelRef: String? }
    struct Plan: Decodable {
        let scheduleId, title: String
        let rule: ScheduleRule
        let status: ScheduleStatus?
    }
    let action: Action
    let operation: Operation
    let scheduleId, title, prompt, nextFireAt, expiresAt: String?
    let status: ScheduleStatus?
    let rule: ScheduleRule?
    let model: Model?
    let items: [Plan]?
    let warnings: [String]?

    var presentable: Bool {
        let identified = scheduleId.map(CloudWorkspace.validID) == true
        if operation == .list { return action == .list && items != nil }
        guard rule != nil, title?.isEmpty == false, operation == .create || identified else { return false }
        switch action {
        case .review:
            guard operation != .get, prompt?.isEmpty == false, expiresAt.flatMap(ScheduleClock.parse) != nil else { return false }
            return ![.create, .resume, .update].contains(operation) || nextFireAt.flatMap(ScheduleClock.parse) != nil
        case .created: return operation == .create && identified
        case .applied: return operation != .get && operation != .create && identified
        case .cancelled: return operation != .get
        case .detail: return operation == .get
        case .list: return false
        }
    }

    func valid(at date: Date) -> Bool {
        guard action == .review, let expiry = expiresAt.flatMap(ScheduleClock.parse), expiry > date else { return false }
        return operation != .create || nextFireAt.flatMap(ScheduleClock.parse).map { $0 > date } == true
    }

    var heading: String {
        switch action {
        case .created: return L10n.text("cloud.schedule.chat.created")
        case .applied:
            switch operation {
            case .delete: return L10n.text("cloud.schedule.deleted")
            case .run: return L10n.text("cloud.schedule.agent.accepted")
            case .pause: return L10n.text("cloud.schedule.paused")
            case .resume: return L10n.text("cloud.schedule.active")
            default: return L10n.text("cloud.schedule.chat.updated")
            }
        case .review: return L10n.text("cloud.schedule.agent.review")
        case .cancelled: return L10n.text("cloud.schedule.agent.cancelled")
        case .detail, .list: return L10n.text("cloud.schedule.title")
        }
    }
}

struct ScheduleCardReference: Identifiable {
    let task, run, call, revision: String
    let card: ScheduleAgentResult
    var id: String { call }

    init?(task: String, item: CloudTaskSnapshot.Item) {
        guard let run = item.runId, let call = item.toolCallId,
              [task, run, call].allSatisfy(CloudWorkspace.validID),
              let revision = item.revision, UInt64(revision) != nil,
              let result = item.schedule?.result, item.name == result.operation.tool, result.presentable,
              item.status == "succeeded" || result.action == .created else { return nil }
        self.task = task
        self.call = call
        self.run = run
        self.revision = revision
        self.card = result
    }

    func matches(_ item: CloudTaskSnapshot.Item) -> Bool {
        item.runId == run && item.toolCallId == call && item.revision == revision &&
            item.name == card.operation.tool && item.schedule?.result?.action == .review
    }

    // A new chat turn would invalidate this card. Only a tap can authorize creation.
    static func creationReview(for text: String, in snapshot: CloudTaskSnapshot) -> Self? {
        let reply = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let run = snapshot.run, run.status == "succeeded",
              run.taskId == nil || run.taskId == snapshot.task.id,
              snapshot.task.latestRunId == nil || snapshot.task.latestRunId == run.id,
              reply.range(of: #"^(确认(创建)?|确定|可以|好的?|就这样|按这个来|同意|yes|ok(ay)?|confirm(ed)?)[。.!！]*$"#,
                          options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        let cards = snapshot.tools.items.compactMap { item -> Self? in
            guard item.runId == run.id, item.schedule?.result?.action == .review else { return nil }
            return Self(task: snapshot.task.id, item: item)
        }
        guard cards.count == 1, let card = cards.first, card.card.operation == .create else { return nil }
        return card
    }

    static func grouped(in snapshot: CloudTaskSnapshot) -> [String: [Self]] {
        let cards = snapshot.tools.items.compactMap { $0.schedule == nil ? nil : Self(task: snapshot.task.id, item: $0) }
        return Dictionary(grouping: cards, by: \.run)
    }
}

#if !REMOTE_UNIT_TESTS
struct ScheduleAgentCard: View {
    @ObservedObject var cloud: CloudWorkspace
    let reference: ScheduleCardReference
    let visible: Bool
    let showSchedule: ((String) -> Void)?
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var submitting = false
    @State private var confirmSensitive = false
    @State private var error: String?
    @State private var retryDecision: Bool?
    @State private var expanded = false
    private var card: ScheduleAgentResult { reference.card }
    private var current: Bool {
        cloud.snapshot?.task.id == reference.task && cloud.snapshot?.run?.id == reference.run
    }
    private var ready: Bool {
        current && visible && cloud.capabilities?.supportsScheduleAgent == true && cloud.snapshot?.run?.status == "succeeded" && !submitting &&
            !cloud.sending && !cloud.detailLoading && !cloud.hasPendingTurn && cloud.pendingControl == nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(card.heading, systemImage: icon)
                .lobsterFont(size: 14, weight: .semibold)
                .accessibilityIdentifier(headingID)
            if let plans = card.items {
                list(plans)
            } else if let title = card.title, let rule = card.rule {
                Text(title).lobsterFont(size: 17, weight: .semibold)
                if card.action != .cancelled {
                    definition(rule)
                    if card.action == .review {
                        controls
                    } else if let id = card.scheduleId, card.operation != .delete, let showSchedule {
                        Button { showSchedule(id) } label: {
                            HStack {
                                Text(L10n.text("cloud.schedule.detail"))
                                Spacer()
                                Image(systemName: "chevron.right").font(.caption)
                            }.frame(minHeight: 42).contentShape(Rectangle())
                        }
                        .disabled(!visible)
                        .accessibilityIdentifier("schedule.agent.detail")
                    }
                }
            }
        }
        .font(.subheadline)
        .buttonStyle(.plain)
        .scheduleCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule.agent.card")
        .alert(card.operation.label, isPresented: $confirmSensitive) {
            Button(L10n.text("common.cancel"), role: .cancel) {}
            Button(card.operation.label, role: card.operation == .delete ? .destructive : nil) { decide(true) }
        } message: {
            Text(L10n.text(card.operation == .run ? "cloud.schedule.runMessage" : "cloud.schedule.deleteMessage"))
        }
    }

    private var icon: String {
        switch card.action {
        case .created, .applied: return "checkmark.circle"
        case .cancelled: return "xmark.circle"
        default: return "clock"
        }
    }

    private var headingID: String {
        switch card.action {
        case .created, .applied: return "schedule.agent.applied"
        case .cancelled: return "schedule.agent.cancelled"
        default: return "schedule.agent.heading"
        }
    }

    @ViewBuilder private func definition(_ rule: ScheduleRule) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(rule.summary + " · " + rule.timeZone)
            if let start = rule.startDate { Text(L10n.text("cloud.schedule.start") + " " + start) }
            if let end = rule.endDate { Text(L10n.text("cloud.schedule.end") + " " + end) }
            if let name = card.model?.displayName ?? card.model?.modelRef {
                Text(L10n.text("cloud.schedule.model") + " · " + name)
            }
            if let next = card.nextFireAt, card.operation != .delete, card.operation != .pause {
                let paused = card.operation == .update && (card.status == .paused || card.status == .blocked)
                Text(L10n.text(paused ? "cloud.schedule.agent.afterResume" : "cloud.schedule.next",
                               ScheduleClock.display(next, zone: rule.timeZone)))
            }
            if card.action == .detail, let status = card.status { Text(status.label) }
        }.foregroundStyle(.secondary).font(.footnote)
        if let prompt = card.prompt {
            Text(verbatim: prompt).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
        }
        if card.warnings?.contains("DST_GAP") == true { Text(L10n.text("cloud.schedule.dstGap")) }
        if card.warnings?.contains("DST_OVERLAP") == true { Text(L10n.text("cloud.schedule.dstOverlap")) }
        if card.warnings?.contains("MISSING_MONTH_DAY") == true { Text(L10n.text("cloud.schedule.missingDay")) }
        if card.warnings?.contains("TIME_ZONE_CHANGED") == true { Text(L10n.text("cloud.schedule.agent.zoneChange")) }
        if card.warnings?.contains("DUPLICATE") == true { Text(L10n.text("cloud.schedule.chat.duplicate")) }
    }

    @ViewBuilder private func list(_ plans: [ScheduleAgentResult.Plan]) -> some View {
        if plans.isEmpty { Text(L10n.text("cloud.schedule.chat.noMatch")) }
        ForEach(plans.prefix(expanded ? plans.count : 3), id: \.scheduleId) { plan in
            Button { showSchedule?(plan.scheduleId) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(plan.title)
                        Text(plan.rule.summary).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if let status = plan.status { Text(status.label).font(.footnote) }
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.disabled(!visible || showSchedule == nil || !CloudWorkspace.validID(plan.scheduleId))
        }
        if plans.count > 3 && !expanded {
            Button(L10n.text("cloud.schedule.agent.more", plans.count)) { expanded = true }
                .frame(minHeight: 44)
        }
    }

    @ViewBuilder private var controls: some View {
        if let error { Text(error).font(.footnote).foregroundColor(.red) }
        if !current || (cloud.snapshot?.run?.isTerminal == true && cloud.snapshot?.run?.status != "succeeded") {
            Text(L10n.text("cloud.schedule.agent.stale")).font(.footnote)
        } else {
            TimelineView(.periodic(from: Date(), by: 10)) { context in
                if !card.valid(at: context.date) && retryDecision == nil {
                    Text(L10n.text("cloud.schedule.agent.stale")).font(.footnote)
                } else {
                    Group {
                        if sizeCategory.isAccessibilityCategory { VStack(spacing: 10) { decisions } }
                        else { HStack(spacing: 10) { decisions } }
                    }.disabled(!ready)
                }
            }
        }
    }

    @ViewBuilder private var decisions: some View {
        Button { decide(false) } label: {
            Text(L10n.text("common.cancel")).lobsterFont(size: 16, weight: .medium)
                .frame(minWidth: 0, maxWidth: .infinity, minHeight: 48)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .background(Capsule().fill(LobsterTheme.Colors.primaryText.opacity(0.08)))
                .overlay(Capsule().strokeBorder(LobsterTheme.Colors.primaryText.opacity(0.25), lineWidth: 1))
        }
        .disabled(retryDecision == true)
        .accessibilityIdentifier("schedule.agent.cancel")
        Button {
            if [.run, .delete].contains(card.operation) { confirmSensitive = true }
            else { decide(true) }
        } label: {
            Text(card.operation.label).schedulePrimary()
        }
        .disabled(retryDecision == false)
        .accessibilityIdentifier("schedule.agent.confirm")
    }

    private func decide(_ approve: Bool) {
        guard ready, card.valid(at: Date()) || retryDecision == approve else { return }
        submitting = true
        error = nil
        cloud.decideSchedule(reference, approve: approve) { result in
            submitting = false
            if case .failure(let failure) = result {
                retryDecision = failure.definitiveScheduleRejection ? nil : approve
                error = retryDecision == nil ? failure.scheduleMessage : L10n.text("cloud.schedule.agent.unknown")
            }
        }
    }
}
#endif
