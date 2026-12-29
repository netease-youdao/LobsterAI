import Combine
import Foundation

/// One foreground page, one desktop, one operation in flight. Changing scope
/// drops the page and leaves only unacknowledged mutation IDs on disk.
@MainActor
final class DesktopScheduleStore: ObservableObject {
    typealias Client = RemoteSessionService.DesktopScheduleClient
    typealias Entry = DesktopScheduleJournal.Entry

    let client: Client
    @Published private(set) var access: DesktopScheduleAccess?
    @Published private(set) var plans: [DesktopPlan] = []
    @Published private(set) var detail: DesktopPlan?
    @Published private(set) var runs: [DesktopScheduleRun] = []
    @Published private(set) var history: [DesktopHistoryPage.Item] = []
    @Published private(set) var selectedResult: DesktopHistoryPage.Item?
    @Published private(set) var filter = DesktopScheduleFilter.all
    @Published private(set) var results: Bool
    @Published private(set) var pending: Entry?
    @Published private(set) var busy = false
    @Published private(set) var progress: String?
    @Published private(set) var error: String?
    @Published private(set) var loaded = false
    @Published private(set) var observedAt: String?
    @Published private(set) var stopping: String?
    @Published private(set) var editor: DesktopScheduleDraft?
    @Published private(set) var preview: DesktopSchedulePreview?
    @Published private(set) var intent: DesktopScheduleIntent?
    @Published private(set) var stale = false
    @Published private(set) var journalReady = false
    @Published var notice: String?
    @Published var questions: [String: RunQuestionDraft] = [:]

    private var clock: ScheduleClock?
    private var plansCursor, historyCursor, runsCursor: String?
    private var active = false
    private var generation = UUID()
    private var journal: DesktopScheduleJournal?
    private var inFlight: String?
    private var wake: (() -> Void)?
    private var delayed: DispatchWorkItem?
    private var invalidate: DispatchWorkItem?
    private var clearExpired: DispatchWorkItem?
    private var refreshAfterRead = false
    private var opened = false
    private var lastPlanRead: Date?
    private var retryAt: Date?

    init(client: Client, results: Bool = false) {
        self.client = client
        self.results = results || !client.supportsPlans
    }

    var device: RemoteDesktopDevice { client.device }
    var zone: String { access?.timeZone ?? TimeZone.current.identifier }
    var now: Date { clock?.now ?? Date() }
    var canRead: Bool { access?.allows(.list) == true && clock != nil }
    var canCreate: Bool { permits(.create) && access?.allows(.preview) == true }
    var hasMore: Bool { (detail != nil ? runsCursor : results ? historyCursor : plansCursor) != nil }

    func permits(_ action: DesktopScheduleAction, on plan: DesktopPlan? = nil) -> Bool {
        guard active, client.current(), access?.allows(action) == true, clock != nil else { return false }
        if action.requiresManagement {
            guard device.hasControlAccess, pending == nil, journalReady else { return false }
        }
        if let plan {
            guard plan.allows(action, enabled: !plan.enabled) else { return false }
            if action == .runNow || action == .update || (action == .setEnabled && !plan.enabled) {
                return access?.allows(.preview) == true
            }
        }
        return true
    }

    private func cancel() {
        generation = UUID()
        delayed?.cancel()
        invalidate?.cancel()
        delayed = nil
        wake = nil
        inFlight = nil
        progress = nil
        busy = false
        refreshAfterRead = false
    }

    private func discardContent(keepSummary: Bool = false) {
        cancel()
        clearExpired?.cancel()
        access = nil
        clock = nil
        detail = nil
        selectedResult = nil
        questions = [:]
        editor = nil
        preview = nil
        intent = nil
        stale = false
        runs = []
        history = []
        historyCursor = nil
        plansCursor = nil
        runsCursor = nil
        loaded = false
        journalReady = false
        journal = nil
        pending = nil
        guard keepSummary, let lastPlanRead, lastPlanRead.timeIntervalSinceNow > -120 else {
            plans = []
            observedAt = nil
            return
        }
        let clear = DispatchWorkItem { [weak self] in
            self?.plans = []
            self?.observedAt = nil
        }
        clearExpired = clear
        DispatchQueue.main.asyncAfter(deadline: .now() + 120 + lastPlanRead.timeIntervalSinceNow, execute: clear)
    }

    func suspend() {
        active = false
        discardContent()
        error = nil
        notice = nil
    }

    func activate(network: Bool) {
        active = network
        if !network {
            discardContent(keepSummary: true)
            error = L10n.text("cloud.schedule.offline")
        } else {
            refresh()
        }
    }

    func connectionChanged(online: Bool) {
        guard active else { return }
        if online { refresh(); return }
        discardContent(keepSummary: true)
        error = L10n.text("desktop.schedule.offline")
        if results && client.supportsHistory { loadHistory() }
    }

    func refresh() {
        guard active, client.current(), !busy, editor == nil, preview == nil else { return }
        if let retryAt, retryAt > Date() { error = L10n.text("cloud.schedule.rateLimit"); return }
        cancel()
        error = nil
        clearExpired?.cancel()
        if !client.supportsPlans { loadHistory(); return }
        busy = true
        let ticket = generation
        client.access { [weak self] response in
            guard let self, self.valid(ticket) else { return }
            self.busy = false
            switch response {
            case .failure(let failure):
                self.discardContent()
                self.fail(failure)
                if self.client.supportsHistory {
                    self.results = true
                    self.loadHistory()
                }
            case .success(let access):
                if self.access?.binding != access.binding {
                    self.discardContent()
                    self.notice = nil
                }
                self.access = access
                self.clock = ScheduleClock(access.serverTime)
                if !self.canRead {
                    self.discardContent(keepSummary: !access.online && access.binding != nil)
                    self.access = access
                    self.error = !access.online ? L10n.text("desktop.schedule.offline") :
                        !access.supported ? L10n.text("desktop.schedule.upgrade") : L10n.text("desktop.schedule.authorize")
                    if self.client.supportsHistory && (!self.opened || access.binding == nil) { self.results = true }
                }
                if let binding = access.binding, binding.valid {
                    let journal = DesktopScheduleJournal(owner: self.client.owner, device: self.device.id, binding: binding)
                    self.journal = journal
                    do {
                        self.pending = try journal.read()
                        self.journalReady = true
                    } catch {
                        self.error = L10n.text("cloud.schedule.journalFailed")
                    }
                }
                self.opened = true
                if let pending = self.pending, pending.recordedAt.timeIntervalSinceNow > -86400,
                   self.journalReady {
                    self.checkReceipt()
                } else { self.loadCurrent() }
            }
        }
    }

    private func valid(_ ticket: UUID) -> Bool {
        active && ticket == generation && client.current()
    }

    private func loadCurrent() {
        if results { loadHistory() }
        else if let detail { show(detail) }
        else if canRead { loadPlans() }
    }

    func switchTab(_ next: Bool) {
        guard results != next, pending == nil || !busy else { return }
        cancel()
        results = next
        detail = nil
        selectedResult = nil
        loaded = false
        refresh()
    }

    func selectFilter(_ next: DesktopScheduleFilter) {
        guard filter != next, pending == nil || !busy else { return }
        cancel()
        filter = next
        plans = []
        plansCursor = nil
        loaded = false
        loadPlans()
    }

    func more() {
        guard !busy, hasMore else { return }
        if let detail { loadRuns(detail, cursor: runsCursor) }
        else if results { loadHistory(cursor: historyCursor) }
        else { loadPlans(cursor: plansCursor) }
    }

    private func loadPlans(cursor: String? = nil) {
        guard permits(.list), let binding = access?.binding else { return }
        submit(.init(.list, binding: binding, now: now, cursor: cursor, filter: filter)) { [weak self] (page: DesktopSchedulePage<DesktopPlan>) in
            guard let self else { return }
            var seen = Set(cursor == nil ? [] : self.plans.map(\.id))
            let valid = page.items.filter { seen.insert($0.id).inserted }
            self.plans = cursor == nil ? valid : self.plans + valid
            self.plansCursor = page.nextCursor
            self.observedAt = page.observedAt
            self.lastPlanRead = Date()
            self.loaded = true
        }
    }

    func show(_ plan: DesktopPlan, then action: DesktopScheduleAction? = nil) {
        guard !busy, permits(.get, on: plan), let binding = access?.binding else { return }
        submit(.init(.get, binding: binding, now: now, scheduleId: plan.id)) { [weak self] (latest: DesktopPlan) in
            guard let self, latest.id == plan.id else { return }
            self.detail = latest
            self.stale = false
            if let stopping = self.stopping, stopping != latest.runningRunId {
                self.stopping = nil
                self.notice = nil
            }
            self.runs = []
            self.runsCursor = nil
            if let action, latest.revision == plan.revision, latest.activityRevision == plan.activityRevision {
                if action == .update { self.edit(latest) }
                else { self.perform(.init(action, plan: latest)) }
            } else {
                if action != nil { self.notice = L10n.text("cloud.schedule.conflict") }
                self.loadRuns(latest)
            }
        }
    }

    func closeDetail() {
        guard !busy || pending == nil else { return }
        cancel()
        detail = nil
        runs = []
        selectedResult = nil
        refresh()
    }

    private func loadRuns(_ plan: DesktopPlan, cursor: String? = nil) {
        guard permits(.runs, on: plan), let binding = access?.binding else { return }
        submit(.init(.runs, binding: binding, now: now, scheduleId: plan.id, cursor: cursor)) { [weak self] (page: DesktopSchedulePage<DesktopScheduleRun>) in
            guard let self else { return }
            var seen = Set(cursor == nil ? [] : self.runs.map(\.id))
            let valid = page.items.filter { seen.insert($0.id).inserted }
            self.runs = cursor == nil ? valid : self.runs + valid
            self.runsCursor = page.nextCursor
        }
    }

    private func loadHistory(cursor: String? = nil) {
        guard !busy, client.current(), client.supportsHistory else { return }
        busy = true
        let ticket = generation
        client.service.automationHistory(device: device.id, kind: .scheduled, cursor: cursor,
                                         user: client.user, localDevice: client.phone) { [weak self] response in
            guard let self, self.valid(ticket) else { return }
            self.busy = false
            switch response {
            case .success(let page):
                self.history = page.merged(with: cursor == nil ? [] : self.history, kind: .scheduled)
                self.historyCursor = page.nextCursor
                self.loaded = true
            case .failure(let error): self.fail(error)
            }
        }
    }

    func reveal(_ ref: DesktopScheduleRun.Reference) {
        guard !busy, client.current(), client.supportsHistory else { return }
        let ticket = generation
        busy = true
        client.history(ref) { [weak self] response in
            guard let self, self.valid(ticket) else { return }
            self.busy = false
            if case .success(let item) = response, item.id == ref.id, item.sourceId == ref.sourceId, item.kind == .scheduled {
                self.selectedResult = item
            } else { self.error = L10n.text("desktop.schedule.noResult") }
        }
    }

    func closeResult() { selectedResult = nil }

    func edit(_ plan: DesktopPlan?) {
        guard !busy, permits(plan == nil ? .create : .update, on: plan), canRead else { return }
        stale = false
        let ticket = generation
        busy = true
        error = nil
        client.service.fetchAgents(deviceId: device.id, user: client.user, localDevice: client.phone) { [weak self] reply in
            guard let self, self.valid(ticket) else { return }
            guard case .success(let agents) = reply, agents.deviceId == self.device.id else {
                self.busy = false
                self.error = L10n.text("desktop.schedule.catalog")
                return
            }
            self.client.service.fetchModels(deviceId: self.device.id, user: self.client.user, localDevice: self.client.phone) { [weak self] reply in
                guard let self, self.valid(ticket) else { return }
                self.busy = false
                guard case .success(let models) = reply, models.deviceId == self.device.id,
                      let draft = DesktopScheduleDraft(plan: plan, agents: agents, models: models, now: self.now, zone: self.zone) else {
                    self.error = L10n.text("desktop.schedule.catalog")
                    return
                }
                self.editor = draft
            }
        }
    }

    func dismissEditor() {
        guard !busy || pending == nil else { return }
        cancel()
        editor = nil
        discardPreview()
        refresh()
    }

    func discardPreview() {
        intent = nil
        preview = nil
        error = nil
    }

    func perform(_ request: DesktopScheduleIntent) {
        guard !busy, permits(request.type, on: request.type == .create ? nil : detail),
              let binding = access?.binding else { return }
        if request.type != .create {
            guard let detail, request.scheduleId == detail.id, request.expectedRevision == detail.revision,
                  request.type != .setEnabled || request.enabled == !detail.enabled else {
                error = L10n.text("cloud.schedule.conflict"); return
            }
        }
        if !request.requiresPreview {
            commit(request, binding: binding)
            return
        }
        guard permits(.preview) else { return }
        submit(.init(.preview, binding: binding, now: now, intent: request)) { [weak self] (preview: DesktopSchedulePreview) in
            guard let self else { return }
            let rule = request.value?.schedule ?? request.patch?.schedule ?? self.detail?.schedule
            guard rule?.agrees(with: preview.schedule) == true, preview.valid(for: request, now: self.now),
                  request.type != .update || self.detail?.enabled == preview.enabled else {
                self.error = L10n.text("cloud.schedule.previewChanged")
                return
            }
            self.intent = request
            self.preview = preview
        }
    }

    func confirm() {
        guard !busy, let intent, let preview, let binding = access?.binding,
              permits(intent.type, on: intent.type == .create ? nil : detail) else { return }
        guard !stale, preview.valid(for: intent, now: now) else {
            discardPreview()
            error = L10n.text("cloud.schedule.expired")
            return
        }
        commit(intent, binding: binding, previewId: preview.previewId)
    }

    private func commit(_ request: DesktopScheduleIntent, binding: DesktopScheduleAccess.Binding, previewId: String? = nil) {
        guard let journal, pending == nil else { return }
        let body = DesktopScheduleRequest(request.type, binding: binding, now: now, intent: request, previewId: previewId)
        let entry = Entry(operationId: body.operationId, type: body.type, recordedAt: Date())
        do {
            guard try journal.read() == nil else { checkReceipt(); return }
            try journal.record(entry)
        } catch {
            self.error = L10n.text("cloud.schedule.journalFailed")
            return
        }
        pending = entry
        submit(body) { [weak self] (value: DesktopScheduleApplied) in
            self?.applied(value, type: request.type)
        }
    }

    func checkReceipt() {
        guard !busy, active, client.current(), let journal else { return }
        do { pending = try journal.read() } catch { self.error = L10n.text("cloud.schedule.journalFailed"); return }
        guard let pending else { return }
        start(pending.operationId)
        let ticket = generation
        client.lookup(pending.operationId) { [weak self] (response: Result<DesktopScheduleReceipt<DesktopScheduleApplied>, Error>) in
            self?.handle(response, ticket: ticket, id: pending.operationId, action: pending.type, poll: 0) { [weak self] value in
                self?.applied(value, type: pending.type)
            }
        }
    }

    private func applied(_ value: DesktopScheduleApplied, type: DesktopScheduleAction) {
        editor = nil
        discardPreview()
        switch type {
        case .delete:
            detail = nil
            notice = L10n.text("cloud.schedule.deleted")
        case .stopRun:
            stopping = detail?.runningRunId
            notice = L10n.text("cloud.schedule.stopping")
        case .runNow:
            notice = L10n.text("cloud.schedule.agent.accepted")
        default:
            notice = L10n.text("desktop.schedule.saved", device.displayName)
        }
        if type == .create, let id = value.scheduleId, let binding = access?.binding, permits(.get) {
            filter = .all
            submit(.init(.get, binding: binding, now: now, scheduleId: id)) { [weak self] (created: DesktopPlan) in
                guard created.id == id else { return }
                self?.detail = created
                self?.loadRuns(created)
            }
        } else {
            refresh()
        }
    }

    private func start(_ id: String) {
        busy = true
        progress = L10n.text("desktop.schedule.waiting", device.displayName)
        inFlight = id
        error = nil
        retryAt = nil
    }

    private func submit<Value>(_ request: DesktopScheduleRequest, consume: @escaping (Value) -> Void) where Value: Decodable {
        guard !busy, active, client.current() else { return }
        let ticket = generation
        start(request.operationId)
        client.submit(request) { [weak self] response in
            self?.handle(response, ticket: ticket, id: request.operationId, action: request.type, poll: -1, consume: consume)
        }
    }

    private func handle<Value>(_ response: Result<DesktopScheduleReceipt<Value>, Error>, ticket: UUID, id: String,
                               action: DesktopScheduleAction, poll: Int, consume: @escaping (Value) -> Void) {
        guard valid(ticket), inFlight == id else { return }
        delayed?.cancel()
        wake = nil
        switch response {
        case .failure(let failure):
            if poll == -1, action.writes, Self.needsReconciliation(failure) {
                scheduleLookup(after: 1000, ticket: ticket, id: id, action: action, poll: 0, consume: consume)
                return
            }
            finish(id, acknowledged: action.writes && poll == -1)
            fail(failure)
        case .success(let receipt):
            guard receipt.operationId == id, UInt64(receipt.statusVersion) != nil else {
                finish(id, acknowledged: false)
                error = L10n.text("cloud.schedule.unavailable")
                return
            }
            switch receipt.status {
            case "accepted", "claimed", "applying", "reconciling":
                if poll >= 10 {
                    finish(id, acknowledged: false)
                    error = action.writes ? L10n.text("cloud.schedule.pending") : L10n.text("desktop.schedule.timeout")
                    return
                }
                if receipt.status == "applying" { progress = L10n.text("desktop.schedule.applying") }
                if receipt.status == "reconciling" { progress = L10n.text("cloud.schedule.pending") }
                let fallback = 1000 << min(poll + 1, 3)
                scheduleLookup(after: max(250, receipt.retryAfterMs ?? fallback), ticket: ticket, id: id,
                               action: action, poll: poll + 1, consume: consume)
            case "rejected", "expired":
                finish(id, acknowledged: action.writes)
                fail(code: receipt.error?.code ?? (receipt.status == "expired" ? 47304 : 0))
            default:
                let success = receipt.resultStatus(for: action)
                finish(id, acknowledged: action.writes && success)
                guard success, let result = receipt.result else {
                    if success && action.writes {
                        editor = nil
                        discardPreview()
                        notice = L10n.text("cloud.schedule.applied")
                        refresh()
                    } else { error = L10n.text("cloud.schedule.unavailable") }
                    return
                }
                consume(result)
                if refreshAfterRead && !busy && editor == nil && preview == nil { refresh() }
            }
        }
    }

    static func needsReconciliation(_ failure: Error) -> Bool {
        guard let api = failure as? RemoteAPIError else { return false }
        if case .server(_, 47006, _, _) = api { return true }
        return RemoteAPIError.isUncertainDeletionSubmission(api)
    }

    private func scheduleLookup<Value: Decodable>(after ms: Int, ticket: UUID, id: String, action: DesktopScheduleAction,
                                                   poll: Int, consume: @escaping (Value) -> Void) {
        let lookup = { [weak self] in
            guard let self, self.valid(ticket), self.inFlight == id, self.wake != nil else { return }
            self.wake = nil
            self.delayed?.cancel()
            self.client.lookup(id) { [weak self] response in
                self?.handle(response, ticket: ticket, id: id, action: action, poll: poll, consume: consume)
            }
        }
        wake = lookup
        let work = DispatchWorkItem(block: lookup)
        delayed = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(min(ms, 86_400_000)), execute: work)
    }

    private func finish(_ id: String, acknowledged: Bool) {
        inFlight = nil
        busy = false
        progress = nil
        if acknowledged, pending?.operationId == id {
            do {
                try journal?.clear(id)
                pending = nil
            } catch { journalReady = false; self.error = L10n.text("cloud.schedule.journalFailed") }
        }
    }

    func receive(_ hint: DesktopScheduleHint) {
        guard active, client.current(), device.id == hint.deviceId else { return }
        if let id = hint.operationId {
            if inFlight == id { wake?() }
            else if pending?.operationId == id && !busy { checkReceipt() }
            return
        }
        if editor != nil || preview != nil {
            // A settings or grant change can arrive while sensitive text is on
            // screen. Re-authorize even though we must not replace the draft.
            let ticket = generation
            client.access { [weak self] response in
                guard let self, self.valid(ticket) else { return }
                guard case .success(let access) = response, access.binding == self.access?.binding,
                      access.allows(.preview) else {
                    self.discardContent()
                    self.error = L10n.text("desktop.schedule.authorize")
                    return
                }
                if !self.busy && self.detail != nil { self.stale = true }
            }
            return
        }
        if busy { refreshAfterRead = true; return }
        invalidate?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.refresh() }
        invalidate = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: work)
    }

    func reloadEditingPlan() {
        guard !busy, let binding = access?.binding, let detail, permits(.get, on: detail) else { return }
        submit(.init(.get, binding: binding, now: now, scheduleId: detail.id)) { [weak self] (latest: DesktopPlan) in
            guard let self, latest.id == detail.id else { return }
            self.detail = latest
            self.stale = false
        }
    }

    private func fail(_ failure: Error) {
        if let api = failure as? RemoteAPIError, case .server(let status, let code, _, _) = api {
            if let ms = api.retryAfterMs { retryAt = Date().addingTimeInterval(Double(ms) / 1000) }
            if status == 403 || status == 401 || api.isSyncTargetChanged { discardContent() }
            fail(code: code)
        } else { error = L10n.text("cloud.schedule.failed") }
    }

    private func fail(code: Int) {
        discardPreview()
        switch code {
        case 47002, 47039, 47305:
            discardContent()
            error = L10n.text("desktop.schedule.authorize")
        case 47001, 47003, 47017:
            discardContent(keepSummary: true)
            error = L10n.text("desktop.schedule.offline")
        case 47008:
            plansCursor = nil
            historyCursor = nil
            runsCursor = nil
            error = L10n.text("cloud.schedule.unavailable")
        case 47011: error = L10n.text("cloud.schedule.rateLimit")
        case 47012, 47019: error = L10n.text("desktop.schedule.invalid")
        case 47029, 47042: error = L10n.text("desktop.schedule.catalog")
        case 47300:
            detail = nil
            editor = nil
            selectedResult = nil
            plans = []
            loaded = false
            error = L10n.text("cloud.schedule.unavailable")
        case 47301, 47302:
            stale = detail != nil
            error = L10n.text("cloud.schedule.conflict")
        case 47303: error = L10n.text("cloud.schedule.busy")
        case 47304, 47306: error = L10n.text("cloud.schedule.expired")
        default: error = L10n.text("cloud.schedule.rejected")
        }
    }
}
