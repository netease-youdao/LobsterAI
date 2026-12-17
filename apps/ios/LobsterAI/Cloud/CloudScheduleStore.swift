import Combine
import Foundation
import Network

struct SchedulePageState {
    var items: [ScheduleOccurrence] = []
    var cursor: String?
    fileprivate var failedRequest: (message: String, more: Bool)?
    var failure: String? { failedRequest?.message }
    var loaded = false
    var loading = false
    fileprivate var loadingMore = false
    var generation = UUID()
    var buffered: [ScheduleOccurrence] = []

    mutating func reconcile(with plans: [CloudSchedule]) {
        let byID = Dictionary(uniqueKeysWithValues: plans.map { ($0.id, $0) })
        func accessible(_ item: ScheduleOccurrence) -> ScheduleOccurrence? {
            guard let plan = byID[item.scheduleId] else { return nil }
            if let last = plan.lastOccurrence, last.id == item.id, last.resultUnavailable == true { return last }
            return item
        }
        items = items.compactMap(accessible)
        buffered = buffered.compactMap(accessible)
    }

    mutating func removeTask(_ id: String) {
        items.removeAll { $0.taskId == id }
        buffered.removeAll { $0.taskId == id }
        // A read started before the deletion may still contain the removed preview.
        if loading {
            generation = UUID()
            loading = false
            loadingMore = false
        }
    }

    mutating func accept(_ page: SchedulePage, more: Bool, holdTop: Bool) {
        failedRequest = nil
        let previous = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { $0.merging($1) })
        var seen = Set<String>()
        let updated = page.items.filter { seen.insert($0.id).inserted }.map { previous[$0.id]?.merging($0) ?? $0 }
        if more {
            let replacements = Dictionary(uniqueKeysWithValues: updated.map { ($0.id, $0) })
            items = items.map { replacements[$0.id] ?? $0 } + updated.filter { previous[$0.id] == nil }
            buffered.removeAll { replacements[$0.id] != nil }
        } else if holdTop && loaded && !items.isEmpty {
            buffered = updated.filter { previous[$0.id] == nil }
            let replacements = Dictionary(uniqueKeysWithValues: updated.map { ($0.id, $0) })
            items = items.map { replacements[$0.id] ?? $0 }
            // The cursor belongs to the retained tail, not the refreshed first page.
            return
        } else {
            items = updated
            buffered = []
        }
        cursor = more && page.nextCursor == cursor ? nil : page.nextCursor
        loaded = true
    }
}

struct ScheduleRefreshPlan {
    private var checks: [String: (date: Date, step: Int)] = [:]
    private var disconnects = 0
    mutating func delay(for rows: [CloudSchedule], now: Date, subscribed: Bool) -> TimeInterval {
        var delay: TimeInterval = 60
        var keep = Set<String>()
        for row in rows {
            if let retry = ScheduleClock.parse(row.inFlight?.recovery?.retryAt), retry > now {
                delay = min(delay, retry.timeIntervalSince(now) + 5)
            }
            guard row.status == .active, let due = ScheduleClock.parse(row.nextFireAt),
                  !(row.lastOccurrence?.kind == "scheduled" && row.lastOccurrence?.scheduledAt == row.nextFireAt) else { continue }
            let key = row.id + "/" + (row.nextFireAt ?? "")
            keep.insert(key)
            var check = checks[key] ?? (date: due.addingTimeInterval(5), step: 0)
            if now >= check.date {
                check.date = now.addingTimeInterval([10.0, 30.0, 60.0][min(2, check.step)])
                check.step += 1
            }
            checks[key] = check
            delay = min(delay, check.date.timeIntervalSince(now))
        }
        checks = checks.filter { keep.contains($0.key) }
        if !subscribed && rows.contains(where: { $0.inFlight != nil }) {
            delay = min(delay, [5.0,10.0,30.0][min(2, disconnects)])
            disconnects += 1
        } else { disconnects = 0 }
        return max(1, delay)
    }
}

extension RemoteAPIError {
    /// Resume and Run Now validate an existing configuration. 48021 also covers
    /// billing and ownership failures, which need their own recovery paths.
    var rejectedScheduleConfiguration: Bool {
        guard case .server(409, 48021, _, let details) = self,
              details?.error?.isBillingRejection != true else { return false }
        switch details?.reason {
        case "CATALOG_CHANGED", "MODEL_UNAVAILABLE", nil: return true
        default: return false
        }
    }

    var definitiveScheduleRejection: Bool {
        guard case .server(let status, let code, _, _) = self, code > 0 else { return false }
        return [400,401,402,403,404,409,413,422,429].contains(status)
    }
    var scheduleMessage: String {
        switch self {
        case .transport: return L10n.text("cloud.schedule.offline")
        case .server(let status, let code, _, let details):
            if status == 402 || details?.error?.isBillingRejection == true {
                if let failure = details?.error {
                    if failure.isPersonalCreditLimit { return L10n.text("cloud.schedule.personalCredits") }
                    if failure.code.hasPrefix("ENTERPRISE_") { return L10n.text("cloud.schedule.enterpriseCredits") }
                }
                return L10n.text("cloud.schedule.credits")
            }
            if status == 403 || details?.reason == "OWNER_UNAVAILABLE" { return L10n.text("cloud.schedule.reauthorize") }
            if let reason = details?.reason, reason == "MODEL_UNAVAILABLE" { return L10n.text("cloud.schedule.selectModel") }
            switch code {
            case 48011: return L10n.text("cloud.auth.unavailable")
            case 48012: return L10n.text("cloud.schedule.unavailable")
            case 48013,48024:
                switch details?.field {
                case "title": return L10n.text("cloud.schedule.invalidTitle")
                case "prompt": return L10n.text("cloud.schedule.invalidPrompt")
                case "model","model.modelRef": return L10n.text("cloud.schedule.selectModel")
                default: return L10n.text("cloud.schedule.invalidTime")
                }
            case 48014,48031: return L10n.text("cloud.schedule.conflict")
            case 48021: return L10n.text("cloud.schedule.catalogChanged")
            case 48030: return L10n.text("cloud.schedule.previewChanged")
            case 48032: return L10n.text("cloud.schedule.busy")
            case 48033: return L10n.text("cloud.schedule.limit")
            case 48035: return L10n.text("cloud.schedule.expired")
            case 48036: return L10n.text("cloud.schedule.closed")
            default:
                if status == 429 { return L10n.text("cloud.schedule.rateLimit") }
                if let reason = details?.reason, let text = ScheduleOccurrence.reasonMessage(reason) { return text }
                return cloudUserMessage(self, fallback: "cloud.schedule.failed")
            }
        default: return L10n.text("cloud.schedule.failed")
        }
    }
}

/// The workspace supplies authenticated transport and rejects stale identity
/// callbacks. The schedule store separately owns page generations and receipts.
@MainActor final class CloudScheduleStore: ObservableObject {
    @Published private(set) var plans: [CloudSchedule] = []
    @Published private(set) var loaded = false
    @Published private(set) var loading = false
    @Published private(set) var failure: String?
    @Published private var currentNotice: (message: String, failedRunScheduleID: String?)?
    var notice: String? {
        get { currentNotice?.message }
        set { currentNotice = newValue.map { ($0, nil) } }
    }
    @Published private(set) var detail: CloudSchedule?
    @Published private(set) var detailID: String?
    @Published private(set) var detailFailure: String?
    @Published var feed = SchedulePageState()
    @Published private(set) var history = SchedulePageState()
    @Published private(set) var pending: [ScheduleIntent] = []
    @Published private(set) var submitting = Set<String>()
    @Published private(set) var online = true
    @Published private(set) var clock: ScheduleClock?
    @Published private(set) var syncedAt: String?
    @Published private(set) var redacting = true
    @Published var results = false
    @Published var filter: ScheduleStatus?
    @Published var focusedOccurrence: String?
    @Published var completed: ScheduleOccurrence?
    @Published var receipt: ScheduleReceipt?
    @Published var closedDraft: ScheduleIntent?
    var holdFeed = false
    var holdHistory = false
    private var announced = Set<String>()
    private var refreshPlan = ScheduleRefreshPlan()
    private var journal: ScheduleJournal?
    private var workspace: CloudWorkspace?
    private var taskRetirement: AnyCancellable?
    private var stamp = UUID()
    private var journalOwner: String?
    private var readGeneration = UUID()
    @Published private(set) var visible = false
    private var detailLoading = false
    private var needsRefresh = false
    private var feedNeedsRefresh = false
    private var prefetchResults = true
    private var monitor: NWPathMonitor?
    private var refreshWork: DispatchWorkItem?
    private var retryAfter: TimeInterval = 0
    private var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }
    var policy: CloudSchedulePolicy? { workspace?.capabilities?.schedulePolicy }
    var mode: CloudCatalog.Mode? { workspace?.catalog?.standard }
    var catalog: CloudCatalog? { workspace?.catalog }
    var supported: Bool {
        workspace?.identityGeneration == stamp && workspace?.capabilities?.features.scheduledTasks == true
    }
    var canShowList: Bool { supported && loaded && !redacting }
    private enum ActivationIssue: String {
        case inactive, journal, throttled, paused, policy, catalog, clock
    }
    private var managementIssue: ActivationIssue? {
        guard visible, supported, loaded, online, failure == nil, !redacting else { return .inactive }
        guard journal != nil else { return .journal }
        guard uptime >= retryAfter else { return .throttled }
        return nil
    }
    var canManage: Bool { managementIssue == nil }
    private var activationIssue: ActivationIssue? {
        if let issue = managementIssue { return issue }
        guard policy?.dispatchEnabled != false else { return .paused }
        guard policy?.allowsActivation == true else { return .policy }
        guard workspace?.capabilities?.features.mainAgent == true, workspace?.discovery == .ready,
              let mode, !mode.models.isEmpty, mode.availability?.permitsCreateAttempt != false else { return .catalog }
        guard clock != nil else { return .clock }
        return nil
    }
    var allowsActivation: Bool { activationIssue == nil }
    var activationMessage: String? {
        switch activationIssue {
        case nil, .inactive: return nil
        case .journal: return L10n.text("cloud.schedule.journalFailed")
        case .throttled: return L10n.text("cloud.schedule.rateLimit")
        case .paused: return L10n.text("cloud.schedule.dispatchOff")
        case .policy: return ScheduleOccurrence.reasonMessage(policy?.reason) ?? L10n.text("cloud.schedule.readOnly")
        case .catalog: return workspace?.discovery == .loading ? nil : L10n.text("cloud.schedule.catalogUnavailable")
        case .clock: return L10n.text("cloud.schedule.clockUnavailable")
        }
    }

    func retryActivation() {
        guard visible, let cloud = workspace else { return }
        switch activationIssue {
        case .journal, .throttled, .clock: enter(cloud)
        case .policy, .catalog, .paused: cloud.refresh()
        case .inactive, nil: break
        }
    }
    var space: String {
        let scope = workspace?.preferenceKey?.split(separator: "|").last
        return scope?.hasPrefix("enterprise.") == true ? L10n.text("cloud.schedule.enterprise") : L10n.text("cloud.schedule.personal")
    }

    func reset(deleted: Bool = false) {
        suspend(privacy: true)
        if let journal { try? journal.clearPrivateData(deleted: deleted) }
        if deleted, let journalOwner { try? ScheduleJournal.destroy(owner: journalOwner) }
        workspace = nil
        taskRetirement = nil
        journal = nil
        journalOwner = nil
        stamp = UUID()
        loaded = false
        failure = nil
        notice = nil
        plans = []
        detail = nil
        detailID = nil
        feed = SchedulePageState()
        history = SchedulePageState()
        pending = []
        submitting = []
        clock = nil
        syncedAt = nil
        focusedOccurrence = nil
        completed = nil
        announced = []
        receipt = nil
        closedDraft = nil
        filter = nil
        results = false
        holdFeed = false
        retryAfter = 0
        refreshPlan = ScheduleRefreshPlan()
    }

    func enter(_ cloud: CloudWorkspace, prefetchResults: Bool = true) {
        guard cloud.capabilities?.features.scheduledTasks == true else { return }
        if stamp != cloud.identityGeneration {
            reset()
            stamp = cloud.identityGeneration
        }
        workspace = cloud
        self.prefetchResults = prefetchResults
        if taskRetirement == nil {
            taskRetirement = cloud.taskRetired.sink { [weak self] id in
                guard let self else { return }
                let interrupted = self.feed.loading || self.history.loading
                self.feed.removeTask(id)
                self.history.removeTask(id)
                if self.completed?.taskId == id { self.completed = nil }
                if interrupted { self.scheduleRefresh() }
            }
        }
        guard let key = cloud.preferenceKey else {
            suspend(privacy: true)
            failure = L10n.text("cloud.auth.unavailable")
            return
        }
        // The conversation and the list share the account's write journal.
        if journal == nil || (!visible && submitting.isEmpty) {
            do {
                journalOwner = cloud.scheduleOwner
                let value = try ScheduleJournal(key: key, owner: journalOwner)
                pending = try value.load()
                journal = value
            } catch { journal = nil }
        }
        if clock == nil { clock = ScheduleClock(policy?.serverNow) }
        if policy?.supportsResultFeed != true { results = false }
        visible = true
        if monitor == nil {
            let monitor = NWPathMonitor()
            self.monitor = monitor
            monitor.pathUpdateHandler = { [weak self, weak monitor] path in
                DispatchQueue.main.async {
                    guard let self, self.monitor === monitor, self.visible else { return }
                    let wasOnline = self.online
                    self.online = path.status != .unsatisfied
                    if self.online && !wasOnline { self.refresh() }
                }
            }
            monitor.start(queue: .main)
        }
        refresh()
    }

    func suspend(privacy: Bool) {
        visible = false
        monitor?.cancel()
        monitor = nil
        invalidateReads()
        if privacy {
            redacting = true
            feedNeedsRefresh = false
            feed = SchedulePageState()
            history = SchedulePageState()
            holdFeed = false
            holdHistory = false
        }
    }

    /// Ignore outstanding reads as a group, including their loading flags.
    /// Command receipts and the write journal have an independent lifetime.
    private func invalidateReads() {
        refreshWork?.cancel()
        readGeneration = UUID()
        loading = false
        detailLoading = false
        history.loading = false
        feed.loading = false
        needsRefresh = false
    }

    func retry() {
        if let cloud = workspace {
            if cloud.discovery == .signIn || cloud.preferenceKey == nil { cloud.refresh() }
            enter(cloud)
        }
    }

    func selectTab(results: Bool) {
        self.results = results
        if detailID != nil {
            closeDetail()
        } else if results && canShowList && !loading && (feedNeedsRefresh || !feed.loaded || feed.failure != nil) {
            loadPage(history: false)
        }
    }

    func scheduleRefresh(after delay: TimeInterval = 0.35) {
        refreshWork?.cancel()
        guard visible, online else { return }
        let work = DispatchWorkItem { [weak self] in self?.refresh() }
        refreshWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(delay, retryAfter - uptime), execute: work)
    }

    func refresh(force: Bool = false) {
        guard visible, supported, online, let cloud = workspace else { return }
        if uptime < retryAfter { scheduleRefresh(); return }
        guard !loading && !detailLoading else {
            if force { needsRefresh = true }
            return
        }
        refreshWork?.cancel()
        let generation = readGeneration
        if let id = detailID {
            detailLoading = true
            getDetail(id) { [weak self] result in
                guard let self, self.readGeneration == generation, self.detailID == id else { return }
                self.detailLoading = false
                switch result {
                case .success(let value):
                    if (UInt64(value.version) ?? 0) >= (UInt64(self.detail?.version ?? "") ?? 0) {
                        let merged = self.detail?.merging(value) ?? value
                        self.detail = merged
                        self.replace(merged)
                    }
                    self.updateTime(value.serverNow)
                    self.failure = nil
                    self.detailFailure = nil
                    self.loadPage(history: true)
                case .failure(let error):
                    self.failed(error)
                    self.detailFailure = error.scheduleMessage
                    self.failure = error.scheduleMessage
                    if case .server(404, _, _, _) = error {
                        self.removePlan(id)
                        self.closeDetail()
                        self.notice = error.scheduleMessage
                        return
                    }
                }
                self.finishRefresh()
            }
            return
        }
        loading = true
        cloud.read("schedules") { [weak self] (result: Result<ScheduleList, RemoteAPIError>) in
            guard let self, generation == self.readGeneration else { return }
            self.loading = false
            switch result {
            case .success(let list):
                self.updateTime(list.serverNow)
                self.failure = nil
                self.loaded = true
                let old = Dictionary(uniqueKeysWithValues: self.plans.map { ($0.id,$0) })
                var ids = Set<String>()
                self.plans = list.items.filter { $0.status != .deleted && CloudWorkspace.validID($0.id) && ids.insert($0.id).inserted }
                    .map { value in
                        guard let known = old[value.id] else { return value }
                        if (UInt64(known.version) ?? 0) > (UInt64(value.version) ?? 0) { return known }
                        if let run = known.inFlight, let latest = value.lastOccurrence, run.id == latest.id,
                           latest.terminal && self.announced.insert(run.id).inserted { self.completed = latest }
                        return known.merging(value)
                    }.sorted(by: CloudSchedule.ordered)
                self.feed.reconcile(with: self.plans)
                self.redacting = false
                // Warm the first page only after the list confirms access. Later
                // list refreshes defer the hidden feed until the user selects it.
                self.feedNeedsRefresh = true
                if self.results || (self.prefetchResults && !self.feed.loaded && self.feed.failure == nil) {
                    self.loadPage(history: false)
                }
            case .failure(let error):
                self.failed(error)
                self.failure = error.scheduleMessage
            }
            self.finishRefresh()
        }
    }

    private func updateTime(_ timestamp: String?) {
        guard let value = ScheduleClock(timestamp) else { return }
        clock = value
        syncedAt = timestamp
    }

    private func finishRefresh() {
        RemoteSyncDiagnostics.record("schedule_permissions activation=\(activationIssue?.rawValue ?? "ready") visible=\(visible) create_pending=\(locked(nil))")
        let rows = detailID == nil ? plans : [detail].compactMap { $0 }
        let delay = clock.map { refreshPlan.delay(for: rows, now: $0.now, subscribed: workspace?.activitySubscribed == true) } ?? 60
        scheduleRefresh(after: needsRefresh ? 0.1 : delay)
        needsRefresh = false
    }

    private func failed(_ error: RemoteAPIError) {
        if let delay = error.retryAfterMs { retryAfter = max(retryAfter, uptime + Double(delay)/1000) }
        if case .server(let status, _, _, _) = error, status == 401 || status == 403 {
            // Re-authorize through the complete list. A detail response alone
            // cannot repopulate the accessible plans or restore loaded state.
            invalidateReads()
            plans = []
            feed = SchedulePageState()
            history = SchedulePageState()
            detail = nil
            detailID = nil
            detailFailure = nil
            focusedOccurrence = nil
            completed = nil
            failure = error.scheduleMessage
            loaded = false
            redacting = true
        }
    }

    private func replace(_ value: CloudSchedule) {
        if let index = plans.firstIndex(where: { $0.id == value.id }) {
            if (UInt64(plans[index].version) ?? 0) <= (UInt64(value.version) ?? 0) { plans[index] = value }
        } else { plans.append(value) }
        plans.sort(by: CloudSchedule.ordered)
    }

    private func removePlan(_ id: String) {
        if completed?.scheduleId == id { completed = nil }
        plans.removeAll { $0.id == id }
        feed.items.removeAll { $0.scheduleId == id }
        feed.buffered.removeAll { $0.scheduleId == id }
    }

    func showDetail(_ id: String, focus: String? = nil) {
        guard CloudWorkspace.validID(id) else { return }
        invalidateReads()
        detailID = id
        holdHistory = false
        detailFailure = nil
        detail = nil
        history = SchedulePageState()
        focusedOccurrence = focus
        refresh()
    }

    func closeDetail() {
        invalidateReads()
        detail = nil
        detailID = nil
        detailFailure = nil
        history = SchedulePageState()
        focusedOccurrence = nil
        refresh()
    }

    func getDetail(_ id: String, completion: @escaping (Result<CloudSchedule,RemoteAPIError>) -> Void) {
        guard CloudWorkspace.validID(id) else { completion(.failure(.invalidConfiguration)); return }
        workspace?.read("schedules/" + id) { (result: Result<CloudSchedule,RemoteAPIError>) in
            if case .success(let value) = result, value.id != id || value.status == .deleted || UInt64(value.version) == nil {
                completion(.failure(.invalidResponse))
            } else { completion(result) }
        }
    }

    func retryPage(history isHistory: Bool) {
        let page = isHistory ? history : feed
        guard !page.loading, let failed = page.failedRequest else { return }
        loadPage(history: isHistory, more: failed.more)
    }

    func loadPage(history isHistory: Bool, more: Bool = false) {
        guard visible, supported, let workspace, online, uptime >= retryAfter else { return }
        var page = isHistory ? history : feed
        // A first-page refresh may supersede pagination, never another first page.
        guard !page.loading || (!more && page.loadingMore), !more || page.cursor != nil else { return }
        let path: String
        if isHistory, let detailID { path = "schedules/" + detailID + "/occurrences" }
        else if !isHistory && canShowList && policy?.supportsResultFeed == true { path = "schedule-occurrences" }
        else { return }
        let generation = readGeneration
        let token = UUID()
        page.loading = true
        page.loadingMore = more
        page.generation = token
        if isHistory {
            history = page
        } else {
            feed = page
            if !more { feedNeedsRefresh = false }
        }
        workspace.read(path, cursor: more ? page.cursor : nil) { [weak self] (result: Result<SchedulePage,RemoteAPIError>) in
            guard let self, generation == self.readGeneration,
                  (isHistory ? self.history : self.feed).generation == token else { return }
            var state = isHistory ? self.history : self.feed
            state.loading = false
            state.loadingMore = false
            switch result {
            case .success(let response):
                if self.redacting {
                    state.items.removeAll()
                    state.buffered = []
                }
                let preservePosition = isHistory ? self.holdHistory : self.holdFeed
                state.accept(response, more: more, holdTop: preservePosition && !self.redacting)
                if isHistory {
                    state.items.removeAll { $0.scheduleId != self.detailID }
                    self.redacting = false
                } else {
                    state.reconcile(with: self.plans)
                }
            case .failure(let error):
                if case .server(410,48017,_,let details) = error, details?.reason == "CURSOR_EXPIRED", more {
                    if isHistory { self.holdHistory = false }
                    else { self.holdFeed = false }
                    self.loadPage(history: isHistory)
                    return
                }
                if error.isUnauthorized || error.requiresReplyContentReconciliation { state = SchedulePageState() }
                // A first-page refresh can fail while the retained tail still has a cursor.
                state.failedRequest = (error.scheduleMessage, more && state.cursor != nil)
                self.failed(error)
                guard generation == self.readGeneration else { return }
            }
            if isHistory { self.history = state }
            else {
                self.feed = state
                if self.results && self.feedNeedsRefresh { self.loadPage(history: false) }
            }
        }
    }

    func readText(_ id: String, cursor: String?, completion: @escaping (Result<ScheduleResultText,RemoteAPIError>) -> Void) {
        guard CloudWorkspace.validID(id), visible, online, uptime >= retryAfter else {
            completion(.failure(.invalidConfiguration)); return
        }
        workspace?.read("schedule-occurrences/" + id + "/result", cursor: cursor, completion: completion)
    }

    private func post<Body: Encodable, Value: Decodable>(_ path: String, _ body: Body,
                    completion: @escaping (Result<Value,RemoteAPIError>) -> Void) {
        guard let workspace, supported else { completion(.failure(.invalidConfiguration)); return }
        workspace.authorized({ api, token, headers, reply in
            api.post(path: "/api/cloud/v1/" + path, body: body, accessToken: token,
                     additionalHeaders: headers, completion: reply)
        }, completion: completion)
    }

    func interpret(_ request: ScheduleChatRequest, completion: @escaping (Result<ScheduleInterpretation,RemoteAPIError>) -> Void) {
        guard visible, online, supported, uptime >= retryAfter, policy?.supportsDialogInterpretation == true else {
            completion(.failure(.invalidConfiguration)); return
        }
        post("schedules/interpret", request) { (result: Result<ScheduleInterpretation,RemoteAPIError>) in
            // Interpretation has its own quota. Exhausting it must not block pause or manual creation.
            if case .failure(let error) = result, case .server(let status, _, _, _) = error,
               status == 401 || status == 403 { self.failed(error) }
            completion(result)
        }
    }

    func preview(_ rule: ScheduleRule, completion: @escaping (Result<SchedulePreview,RemoteAPIError>) -> Void) {
        guard online, uptime >= retryAfter else { completion(.failure(.invalidConfiguration)); return }
        post("schedules/preview", SchedulePreviewRequest(rule: rule)) { (result: Result<SchedulePreview,RemoteAPIError>) in
            if case .failure(let error) = result { self.failed(error) }
            if case .success(let preview) = result, !preview.isValid(for: rule) {
                completion(.failure(.invalidResponse))
            } else { completion(result) }
        }
    }

    func locked(_ id: String?) -> Bool { pending.contains { $0.scheduleId == id } }

    func showSubmissionFailure(_ error: RemoteAPIError, for intent: ScheduleIntent) {
        if locked(intent.scheduleId) {
            notice = L10n.text("cloud.schedule.pending")
        } else if intent.operation == .runNow, let id = intent.scheduleId, error.rejectedScheduleConfiguration {
            // Run Now uses the saved configuration. There is no model field to fill in here.
            currentNotice = (L10n.text("cloud.schedule.runConfigurationUnavailable"), id)
        } else {
            notice = error.scheduleMessage
        }
    }

    func clearRunFailure(for scheduleID: String) {
        if currentNotice?.failedRunScheduleID == scheduleID { currentNotice = nil }
    }

    func send(_ intent: ScheduleIntent, completion: @escaping (Result<ScheduleReceipt,RemoteAPIError>) -> Void) {
        guard canManage, let journal, !locked(intent.scheduleId), let body = intent.body,
              (intent.operation == .create) == (intent.scheduleId == nil),
              intent.scheduleId.map(CloudWorkspace.validID) ?? true,
              allowsActivation || [.pause,.delete].contains(intent.operation) else {
            completion(.failure(.invalidConfiguration)); return
        }
        do { try journal.save(intent) }
        catch { notice = L10n.text("cloud.schedule.journalFailed"); completion(.failure(.invalidConfiguration)); return }
        if closedDraft?.scheduleId == intent.scheduleId { closedDraft = nil }
        pending.append(intent.body?.reauthorizationToken == nil ? intent : intent.redacted)
        submitting.insert(intent.id)
        post(intent.path, body) { [weak self] (result: Result<ScheduleReceipt, RemoteAPIError>) in
            guard let self, self.submitting.remove(intent.id) != nil else { return }
            switch result {
            case .success(let value) where value.matches(intent):
                self.settle(intent, receipt: value)
                completion(.success(value))
            case .failure(let error) where error.definitiveScheduleRejection:
                self.settle(intent, receipt: nil)
                self.failed(error)
                if error.rejectedScheduleConfiguration { self.workspace?.refresh() }
                completion(.failure(error))
            default:
                if case .failure(let error) = result { self.failed(error) }
                self.notice = L10n.text("cloud.schedule.pending")
                completion(.failure(.invalidResponse))
            }
            self.refresh(force: true)
        }
    }

    func check(_ intent: ScheduleIntent, resolved: ((ScheduleResolution) -> Void)? = nil) {
        guard visible, online, supported, uptime >= retryAfter, pending.contains(where: { $0.id == intent.id }),
              submitting.insert(intent.id).inserted else { return }
        post("schedule-requests/" + intent.id + "/resolve", intent.check) { [weak self] (result: Result<ScheduleResolution,RemoteAPIError>) in
            guard let self, self.submitting.remove(intent.id) != nil else { return }
            switch result {
            case .success(let value) where value.matches(intent):
                self.settle(intent, receipt: value.receipt)
                if value.resolution == "closed", intent.body?.prompt != nil { self.closedDraft = intent }
                self.notice = value.receipt == nil ? L10n.text("cloud.schedule.closed") : L10n.text("cloud.schedule.applied")
                if let resolved { resolved(value) }
                else if self.visible, let receipt = value.receipt, receipt.resourceState != "deleted",
                   intent.operation == .runNow || intent.operation == .create {
                    if intent.operation == .create && !self.results { self.filter = nil }
                    self.showDetail(receipt.scheduleId, focus: receipt.occurrenceId)
                }
                self.refresh(force: true)
            case .failure(let error):
                self.failed(error)
                self.notice = error.scheduleMessage
                self.scheduleRefresh()
            default: self.notice = L10n.text("cloud.schedule.pending")
            }
        }
    }

    private func settle(_ intent: ScheduleIntent, receipt: ScheduleReceipt?) {
        do { try journal?.remove(intent) }
        catch { notice = L10n.text("cloud.schedule.journalFailed"); return }
        pending.removeAll { $0.id == intent.id }
        guard let receipt else { return }
        clearRunFailure(for: receipt.scheduleId)
        if intent.operation.isToggle {
            if let index = plans.firstIndex(where: { $0.id == receipt.scheduleId }) {
                plans[index].applyToggle(receipt, operation: intent.operation)
            }
            if detail?.id == receipt.scheduleId { detail?.applyToggle(receipt, operation: intent.operation) }
        }
        self.receipt = receipt
        if receipt.resourceState == "deleted" {
            // A list or result page requested before the deletion may arrive
            // after the receipt, even if the subsequent refresh is offline.
            invalidateReads()
            removePlan(receipt.scheduleId)
            if detailID == receipt.scheduleId { closeDetail() }
        }
    }
}
