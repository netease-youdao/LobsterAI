import Foundation

/// Main-thread, single-flight writes: a slow system callback must never restore
/// an older unread count after a read, deletion, or account reset.
final class RemoteUnreadBadgeWriter {
    typealias Write = (Int, @escaping (Bool) -> Void) -> Void
    private let write: Write
    private let retry: (@escaping () -> Void) -> Void
    private var desired = 0
    private var revision = 0
    private var writing = false
    private var retries = 0
    private var idleCallbacks: [() -> Void] = []
    private var retryPending = false

    func whenIdle(_ completion: @escaping () -> Void) {
        if writing || retryPending { idleCallbacks.append(completion) }
        else { completion() }
    }

    init(write: @escaping Write,
         retry: @escaping (@escaping () -> Void) -> Void = { action in
             DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: action)
         }) {
        self.write = write
        self.retry = retry
    }

    func update(count: Int) {
        desired = max(0, count)
        revision += 1
        retries = 0
        retryPending = false
        flush()
    }

    private func flush() {
        guard !writing else { return }
        writing = true
        let token = revision
        write(desired) { [weak self] success in
            guard let self else { return }
            self.writing = false
            if token != self.revision {
                self.flush()
            } else if !success && self.retries < 2 {
                self.retries += 1
                self.retryPending = true
                self.retry { [weak self] in
                    guard let self, self.revision == token else { return }
                    self.retryPending = false
                    self.flush()
                }
            } else {
                let callbacks = self.idleCallbacks
                self.idleCallbacks = []
                callbacks.forEach { $0() }
            }
        }
    }
}

/// Main-thread lease. Each background entry gets at most one system time budget.
/// Late expiration / badge callbacks cannot terminate a newer foreground session.
final class RemoteBackgroundSyncLease {
    private let begin: (@escaping () -> Void) -> Int?
    private let end: (Int) -> Void
    private let pause: () -> Void
    private let flushBadge: (@escaping () -> Void) -> Void
    private var identifier: Int?
    private var generation = 0
    private var background = false
    private(set) var keepingConnection = false

    init(begin: @escaping (@escaping () -> Void) -> Int?, end: @escaping (Int) -> Void,
         pause: @escaping () -> Void, flushBadge: @escaping (@escaping () -> Void) -> Void) {
        self.begin = begin; self.end = end; self.pause = pause; self.flushBadge = flushBadge
    }

    deinit { if let identifier { end(identifier) } }

    func enterBackground(hasWork: Bool) {
        guard !background else { return }
        background = true
        generation += 1
        guard hasWork else { pause(); return }
        let token = generation
        identifier = begin { [weak self] in
            guard let self, self.generation == token, self.background, self.identifier != nil else { return }
            self.keepingConnection = false
            self.pause()
            self.release()
        }
        keepingConnection = identifier != nil
        if !keepingConnection { pause() }
    }

    func update(hasWork: Bool) {
        guard background, keepingConnection, !hasWork else { return }
        keepingConnection = false
        pause()
        let token = generation
        // Submit the completion badge before surrendering the remaining CPU time.
        flushBadge { [weak self] in
            guard let self, self.generation == token else { return }
            self.release()
        }
    }

    func enterForeground() {
        background = false
        generation += 1
        keepingConnection = false
        release()
    }

    func cancel() {
        generation += 1
        keepingConnection = false
        if background { pause() }
        release()
    }

    private func release() {
        guard let identifier else { return }
        self.identifier = nil
        end(identifier)
    }
}

/// Keep all observed sessions, not only the currently displayed catalog page.
struct RemoteBackgroundSessionActivity {
    private static let inFlightRunStatuses: Set<String> = [
        "starting", "queued", "running", "cancelling", "reconciling"
    ]

    private var summaries: [String: RemoteSessionSummary] = [:]
    private var observedRuns: [String: Set<String>] = [:]
    private var progressDates: [String: Date] = [:]
    private var progressSequences: [String: String] = [:]
    var hasWork: Bool {
        summaries.values.contains {
            let status = $0.run?.status ?? $0.localStatus
            return Self.inFlightRunStatuses.contains(status)
                || ["waiting_user", "waiting_approval", "waiting_local"].contains(status)
        }
    }

    private static func isInFlightRun(_ session: RemoteSessionSummary) -> Bool {
        guard let run = session.run, run.finishedAt == nil else { return false }
        return inFlightRunStatuses.contains(run.status)
    }

    func latestSummary(for sessionID: String) -> RemoteSessionSummary? { summaries[sessionID] }
    func lastProgressDate(for sessionID: String) -> Date? { progressDates[sessionID] }

    func drawerTaskActivity(
        for session: RemoteSessionSummary,
        pendingUpdatedAt: Date? = nil
    ) -> DrawerTaskActivity {
        let latest = latestSummary(for: session.sessionId) ?? session
        let authoritativeUpdatedAt = RemoteCommandDate.date(latest.updatedAt)
        let progressDate = Self.maxDate(lastProgressDate(for: session.sessionId), pendingUpdatedAt)
        let displayDate = Self.maxDate(authoritativeUpdatedAt, pendingUpdatedAt)
        return DrawerTaskActivity(
            session: latest,
            lastProgressAt: progressDate,
            displayUpdatedAt: displayDate,
            isPendingExecution: pendingUpdatedAt != nil
        )
    }

    private static func maxDate(_ lhs: Date?, _ rhs: Date?) -> Date? {
        switch (lhs, rhs) {
        case let (a?, b?): return max(a, b)
        case let (a?, nil): return a
        case let (nil, b?): return b
        case (nil, nil): return nil
        }
    }

    // Streaming events do not necessarily update the catalog's updatedAt/latestSeq.
    // Only a newly committed event on an active run extends the display timeout, never a replay.
    mutating func recordProgress(sessionID: String, seq: String, now: Date = Date()) {
        guard let summary = summaries[sessionID], RemoteDecimalString.normalized(seq) != nil,
              RemoteDecimalString.compare(seq, progressSequences[sessionID] ?? "0") == .orderedDescending else { return }
        progressSequences[sessionID] = seq
        if Self.isInFlightRun(summary) {
            progressDates[sessionID] = now
        }
    }

    func needsExecutionObservation(_ command: RemotePendingCommand) -> Bool {
        if !command.status.isTerminal { return true }
        guard command.status == .applied,
              [.createSession, .sendMessage].contains(command.request.type) else { return false }
        // "Applied" acknowledges the launch command, not completion of its run.
        guard let sessionID = command.request.sessionId ?? command.response?.sessionId else { return true }
        if let runID = command.runId {
            return observedRuns[sessionID]?.contains(runID) != true
        }
        // A create receipt identifies a new session, so any observed run in that
        // session belongs to this launch or a later turn. Legacy summaries can
        // also report completion without a run projection.
        if command.request.type == .createSession,
           let summary = summaries[sessionID], summary.deviceId == command.request.deviceId {
            return observedRuns[sessionID]?.isEmpty != false
                && !["completed", "error"].contains(summary.localStatus)
        }
        // Legacy follow-up receipts omit runId. Wait for a newer projection, or expiration
        // of the bounded background lease, instead of assuming the task finished.
        guard let expected = command.request.expectedControlVersion,
              let summary = summaries[sessionID] else { return true }
        return RemoteDecimalString.compare(summary.controlVersion, expected) != .orderedDescending
    }

    mutating func observe(_ sessions: [RemoteSessionSummary], now: Date = Date()) {
        for session in sessions {
            guard RemoteDecimalString.normalized(session.controlVersion) != nil,
                  RemoteDecimalString.normalized(session.latestSeq) != nil,
                  session.run.map({ !$0.runId.isEmpty && RemoteDecimalString.normalized($0.statusVersion) != nil }) != false else { continue }
            if let old = summaries[session.sessionId] {
                guard session.deviceId == old.deviceId,
                      RemoteDecimalString.compare(session.controlVersion, old.controlVersion) != .orderedAscending,
                      RemoteDecimalString.compare(session.latestSeq, old.latestSeq) != .orderedAscending else { continue }
                if old.run?.runId != session.run?.runId,
                   session.controlVersion == old.controlVersion, session.latestSeq == old.latestSeq { continue }
                if let run = session.run, let previous = old.run, run.runId == previous.runId {
                    guard let order = RemoteDecimalString.compare(run.statusVersion, previous.statusVersion),
                          order != .orderedAscending else { continue }
                    if order == .orderedSame,
                       ["succeeded", "failed", "cancelled", "interrupted", "timed_out"].contains(previous.status),
                       !["succeeded", "failed", "cancelled", "interrupted", "timed_out"].contains(run.status) { continue }
                }
            }
            let authoritativeUpdatedAt = RemoteCommandDate.date(session.updatedAt)
            if let old = summaries[session.sessionId] {
                if Self.isInFlightRun(session) {
                    if old.run?.runId != session.run?.runId || old.run?.statusVersion != session.run?.statusVersion
                        || RemoteDecimalString.compare(session.latestSeq, old.latestSeq) == .orderedDescending
                        || (authoritativeUpdatedAt.map { date in
                            RemoteCommandDate.date(old.updatedAt).map { date > $0 } ?? true
                        } ?? false) {
                        progressDates[session.sessionId] = now
                    }
                } else {
                    // Historical backfill or completed sessions must never inherit local wall-clock time.
                    progressDates[session.sessionId] = authoritativeUpdatedAt
                }
            } else {
                progressDates[session.sessionId] = authoritativeUpdatedAt
            }
            if RemoteDecimalString.compare(session.latestSeq, progressSequences[session.sessionId] ?? "0") == .orderedDescending {
                progressSequences[session.sessionId] = session.latestSeq
            }
            summaries[session.sessionId] = session
            if let run = session.run { observedRuns[session.sessionId, default: []].insert(run.runId) }
        }
    }

    mutating func forget(sessionID: String) {
        summaries.removeValue(forKey: sessionID)
        observedRuns.removeValue(forKey: sessionID)
        progressDates.removeValue(forKey: sessionID)
        progressSequences.removeValue(forKey: sessionID)
    }
    mutating func forget(deviceID: String) {
        for id in summaries.values.filter({ $0.deviceId == deviceID }).map(\.sessionId) {
            forget(sessionID: id)
        }
    }
}

/// Local to one owner/sync target. Catalog pagination is never a deletion signal.
struct RemoteSessionReadState {
    struct Entry: Codable, Equatable {
        let sessionId: String
        let deviceId: String
        let runId: String?
        let statusVersion: String
        let controlVersion: String
        var latestSeq: String
        let completed: Bool
        var unread: Bool
        var failed: Bool = false
        var failedUnread: Bool = false
        var pendingRead = false

        private enum CodingKeys: String, CodingKey {
            case sessionId, deviceId, runId, statusVersion, controlVersion, latestSeq, completed, unread, failed, failedUnread, pendingRead
        }

        init(sessionId: String, deviceId: String, runId: String?, statusVersion: String,
             controlVersion: String, latestSeq: String, completed: Bool, unread: Bool,
             failed: Bool = false, failedUnread: Bool = false) {
            self.sessionId = sessionId
            self.deviceId = deviceId
            self.runId = runId
            self.statusVersion = statusVersion
            self.controlVersion = controlVersion
            self.latestSeq = latestSeq
            self.completed = completed
            self.unread = unread
            self.failed = failed
            self.failedUnread = failedUnread
        }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            sessionId = try values.decode(String.self, forKey: .sessionId)
            deviceId = try values.decode(String.self, forKey: .deviceId)
            runId = try values.decodeIfPresent(String.self, forKey: .runId)
            statusVersion = try values.decode(String.self, forKey: .statusVersion)
            controlVersion = try values.decode(String.self, forKey: .controlVersion)
            latestSeq = try values.decode(String.self, forKey: .latestSeq)
            completed = try values.decode(Bool.self, forKey: .completed)
            unread = try values.decode(Bool.self, forKey: .unread)
            failed = try values.decodeIfPresent(Bool.self, forKey: .failed) ?? false
            pendingRead = (try? values.decode(Bool.self, forKey: .pendingRead)) == true
                && completed && !unread && runId != nil
            failedUnread = try values.decodeIfPresent(Bool.self, forKey: .failedUnread) ?? false
        }

        var receipt: RemoteReadReceipt? {
            guard completed, let runId else { return nil }
            return RemoteReadReceipt(deviceId: deviceId, sessionId: sessionId, runId: runId)
        }

        var isValid: Bool {
            !sessionId.isEmpty && !deviceId.isEmpty && runId?.isEmpty != true
                && [statusVersion, controlVersion, latestSeq].allSatisfy { RemoteDecimalString.normalized($0) != nil }
                && (!unread || completed)
                && (!failedUnread || failed)
                && !(completed && failed)
        }
    }

    var baseline: Date?
    var entries: [String: Entry] = [:]
    var unreadIDs: Set<String> { Set(entries.values.filter(\.unread).map(\.sessionId)) }
    var failedUnreadIDs: Set<String> { Set(entries.values.filter(\.failedUnread).map(\.sessionId)) }

    static func isAbnormalTerminalRunStatus(_ status: String) -> Bool {
        ["failed", "interrupted", "timed_out"].contains(status)
    }

    static func isAbnormalTerminalSession(_ session: RemoteSessionSummary) -> Bool {
        if let run = session.run {
            guard !run.runId.isEmpty, RemoteDecimalString.normalized(run.statusVersion) != nil else { return false }
            return isAbnormalTerminalRunStatus(run.status)
        }
        return session.localStatus == "error"
    }

    static func canMarkFailureDisplayed(_ cache: RemoteSessionCache, visible: Bool,
                                        foreground: Bool, partial: Bool) -> Bool {
        guard visible, foreground, !partial,
              isAbnormalTerminalSession(cache.session),
              let comparison = RemoteDecimalString.compare(cache.lastAppliedSeq, cache.session.latestSeq),
              comparison != .orderedAscending else { return false }
        return true
    }

    // The latest page is in display order. A reference or user turn after a reply prevents acknowledgement.
    static func latestReplyOnPage(_ messages: [RemoteMessageItem]) -> RemoteMessage? {
        let last = messages.last { item in
            guard case .message(let message) = item else { return true }
            return message.role != "tool" && message.role != "notice"
        }
        guard case .message(let reply)? = last, reply.role == "assistant" else { return nil }
        return reply
    }

    static func canMarkDisplayed(_ cache: RemoteSessionCache, visible: Bool,
                                 foreground: Bool, partial: Bool,
                                 verifiedPartialReply: RemoteMessage? = nil,
                                 contentIsLoaded: (RemoteReplyContentReference) -> Bool = { _ in false }) -> Bool {
        let appliedSeq = partial && verifiedPartialReply != nil ? cache.session.latestSeq : cache.lastAppliedSeq
        guard visible, foreground, !partial || verifiedPartialReply != nil,
              let comparison = RemoteDecimalString.compare(appliedSeq, cache.session.latestSeq),
              comparison != .orderedAscending else { return false }
        guard cache.messages.allSatisfy({ RemoteDecimalString.normalized($0.displayOrdinal) != nil }) else { return false }
        let latestUser = cache.messages.compactMap { item -> String? in
            guard case .message(let message) = item, message.role == "user" else { return nil }
            return message.effectiveDisplayOrdinal
        }.max { RemoteDecimalString.compare($0, $1) == .orderedAscending }
        let response = cache.messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "assistant",
                  RemoteConversationVisibility.isVisible(item) else { return nil }
            if let run = cache.session.run, let runId = message.runId, run.runId != runId { return nil }
            if let latestUser, RemoteDecimalString.compare(message.effectiveDisplayOrdinal, latestUser) != .orderedDescending { return nil }
            return message
        }.max { RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending }
        guard let response, response.status == "complete", response.contentState == "complete" else { return false }
        if partial {
            guard response == verifiedPartialReply else { return false }
            if let run = cache.session.run {
                guard run.status == "succeeded" else { return false }
                if response.runId == nil {
                    let userMatchesRun = cache.messages.contains { item in
                        guard case .message(let user) = item else { return false }
                        return user.role == "user" && user.effectiveDisplayOrdinal == latestUser && user.runId == run.runId
                    }
                    if !userMatchesRun {
                        guard let started = run.startedAt.flatMap(RemoteCommandDate.date),
                              let created = RemoteCommandDate.date(response.createdAt), created >= started else { return false }
                    }
                }
            } else {
                guard cache.session.hasExplicitNullRun, cache.session.localStatus == "completed" else { return false }
            }
        }
        // A newer unresolved message may be the final answer, rather than the older
        // inline response. Thinking/tool-only rows are not a displayed result either.
        guard !cache.messages.contains(where: { item in
            if case .reference = item {
                return RemoteDecimalString.compare(item.displayOrdinal, response.effectiveDisplayOrdinal) == .orderedDescending
            }
            return false
        }) else { return false }
        guard response.blocks.compactMap(\.contentRef).allSatisfy(contentIsLoaded) else { return false }
        if response.blocks.isEmpty { return !response.preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return response.blocks.contains { block in
            switch block.type {
            case "text", "markdown":
                return block.contentRef != nil || block.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            case "artifact": return block.artifactId != nil
            default: return false
            }
        }
    }

    /// Only authoritative network summaries establish the baseline/observe changes.
    /// A displayed cache can acknowledge an already observed version, never create one.
    mutating func observe(_ session: RemoteSessionSummary, read: Bool, locallyCreated: Bool = false,
                          queueRead: Bool = true) -> Entry? {
        guard let baseline,
              RemoteDecimalString.normalized(session.controlVersion) != nil,
              RemoteDecimalString.normalized(session.latestSeq) != nil,
              session.run.map({ !$0.runId.isEmpty && RemoteDecimalString.normalized($0.statusVersion) != nil }) != false else { return nil }
        let old = entries[session.sessionId]
        let completed = session.run.map { $0.status == "succeeded" } ?? (session.localStatus == "completed")
        let failed = session.run.map { Self.isAbnormalTerminalRunStatus($0.status) } ?? (session.localStatus == "error")
        let candidate = Entry(sessionId: session.sessionId, deviceId: session.deviceId,
                              runId: session.run?.runId, statusVersion: session.run?.statusVersion ?? "0",
                              controlVersion: session.controlVersion, latestSeq: session.latestSeq,
                              completed: completed, unread: false, failed: failed, failedUnread: false)
        // Legacy summaries can acquire a run ID without advancing either watermark.
        let fillsLegacyRun = old?.runId == nil && candidate.runId != nil &&
            old?.controlVersion == candidate.controlVersion && old?.latestSeq == candidate.latestSeq &&
            ((old?.completed == true && completed) || (old?.failed == true && failed))
        if let old {
            guard old.isValid, old.deviceId == candidate.deviceId,
                  RemoteDecimalString.compare(candidate.controlVersion, old.controlVersion) != .orderedAscending,
                  RemoteDecimalString.compare(candidate.latestSeq, old.latestSeq) != .orderedAscending else { return nil }
            if old.runId == candidate.runId {
                guard RemoteDecimalString.compare(candidate.statusVersion, old.statusVersion) != .orderedAscending else { return nil }
                // A known completed run cannot regress on a control-only refresh.
                // Without run IDs, an advanced control version can start a new turn.
                if (old.completed || old.failed) && !(completed || failed) && candidate.statusVersion == old.statusVersion
                    && ((old.completed && old.runId != nil) || candidate.controlVersion == old.controlVersion) { return nil }
            } else if !fillsLegacyRun && candidate.controlVersion == old.controlVersion && candidate.latestSeq == old.latestSeq {
                return nil
            }
        }
        if read {
            // Merely opening a cached detail cannot acknowledge a newer completion or failure.
            guard let old, old.runId == candidate.runId,
                  (old.completed && completed) || (old.failed && failed) else { return nil }
        }
        var next = candidate
        if let old, old.runId == next.runId, old.statusVersion == next.statusVersion,
           old.controlVersion == next.controlVersion, old.completed == next.completed, old.failed == next.failed {
            // Streaming message sequence changes alone are not read-state changes.
            // Keep the completion watermark without writing on every message delta.
            next.latestSeq = old.latestSeq
        }
        if completed {
            if let old, old.completed, old.runId == next.runId || fillsLegacyRun {
                next.unread = old.unread
            } else if old != nil {
                next.unread = true
            } else {
                // Previously unseen history stays quiet; completions after installation
                // are discoverable even when their running state was never downloaded.
                let evidenceDate = [session.run?.finishedAt, session.run?.startedAt, session.createdAt]
                    .compactMap { $0.flatMap(RemoteResponseActivityDateParser.date(from:)) }.first
                next.unread = locallyCreated || evidenceDate.map { $0 > baseline } == true
            }
        } else if failed {
            if let old, old.failed, old.runId == next.runId || fillsLegacyRun {
                next.failedUnread = old.failedUnread
            } else if let old {
                // An entry persisted before failure tracking existed at the exact same version
                // represents historical state rather than a newly observed failure transition.
                let sameSnapshot = old.runId == next.runId
                    && old.statusVersion == next.statusVersion
                    && old.controlVersion == next.controlVersion
                next.failedUnread = !sameSnapshot
            } else {
                // Previously unseen history stays quiet; abnormal endings after baseline
                // are discoverable even when their running state was never downloaded.
                next.failedUnread = session.run?.finishedAt.flatMap(RemoteResponseActivityDateParser.date(from:)).map { $0 > baseline } ?? false
            }
        }
        if completed, let runId = next.runId {
            next.pendingRead = old?.runId == runId && old?.pendingRead == true
            if session.lastReadRunId == runId {
                next.unread = false
                next.pendingRead = false
            } else if queueRead && read && next.unread {
                next.pendingRead = true
            }
        }
        if read {
            next.unread = false
            next.failedUnread = false
        }
        guard next != old else { return nil }
        entries[session.sessionId] = next
        return next
    }
}

protocol RemoteSessionReadStoring: AnyObject {
    func loadReadState(scope: RemoteOwnerScope, completion: @escaping (Result<RemoteSessionReadState, RemoteStoreError>) -> Void)
    func saveReadState(baseline: Date, entries: [RemoteSessionReadState.Entry], scope: RemoteOwnerScope,
                       completion: @escaping (Result<Void, RemoteStoreError>) -> Void)
}

/// Main-thread coordinator. Storage work/encoding runs on RemoteStore's serial queue.
/// Failed loads disable only the indicators; failed writes remain dirty for the next update.
final class RemoteSessionReadTracker {
    private let store: RemoteSessionReadStoring
    private var scope: RemoteOwnerScope?
    private var generation = UUID()
    private var state: RemoteSessionReadState?
    private var loading = false
    private var replayingPending = false
    private var pending: [() -> Void] = []
    private var dirty: [String: RemoteSessionReadState.Entry] = [:]
    private var baselineDirty = false
    var onChange: (Set<String>) -> Void = { _ in }
    private var earlyReads = Set<RemoteReadReceipt>()
    private var deferred = Set<RemoteReadReceipt>()
    private var failures: [RemoteReadReceipt: Int] = [:]
    private var retryGeneration = UUID()
    private var reconciliation: UUID?
    private(set) var reconciliationVersion = UUID()
    private var reconcileAll = false
    private var checks = Set<RemoteReadReceipt>()
    // Before bootstrap, keep offline acknowledgements. Only an explicit legacy capability result opts out.
    var allowsRemoteReads = true
    var canSync: (RemoteOwnerScope) -> Bool = { _ in true }
    var queryReads: ((RemoteOwnerScope, String, [String], @escaping ([RemoteReadReceipt]?) -> Void) -> Void)?
    private var upload: UUID?
    var sendRead: ((RemoteOwnerScope, RemoteReadReceipt, @escaping (Bool) -> Void) -> Void)?
    var onFailedUnreadChange: (Set<String>) -> Void = { _ in }

    init(store: RemoteSessionReadStoring = RemoteStore.shared) { self.store = store }

    func configure(scope: RemoteOwnerScope) {
        guard self.scope != scope || (!loading && state == nil) else { return }
        // A temporary storage failure can outlast socket recovery. Keep the request for this owner only.
        let retryReconciliation = self.scope == scope && reconcileAll
        reset()
        reconcileAll = retryReconciliation
        self.scope = scope
        loading = true
        let token = generation
        let started = ProcessInfo.processInfo.systemUptime
        RemoteSyncDiagnostics.record("session_read_state load_started")
        store.loadReadState(scope: scope) { [weak self] result in
            guard let self, self.generation == token else { return }
            self.loading = false
            if case .success(let state) = result {
                self.state = state
                self.replayingPending = true
                let queued = self.pending
                self.pending = []
                queued.forEach { $0() }
                self.replayingPending = false
                self.publish()
                self.persist()
                self.flushReads()
                self.drainQueries()
                RemoteSyncDiagnostics.record("session_read_state loaded entries=\(state.entries.count) replayed=\(queued.count) elapsed_ms=\(RemoteSyncDiagnostics.elapsed(since: started))")
            } else {
                self.pending = []
                RemoteSyncDiagnostics.record("session_read_state load_failed")
            }
        }
    }

    func reset() {
        generation = UUID()
        earlyReads.removeAll()
        cancelReadUpload()
        scope = nil
        state = nil
        loading = false
        replayingPending = false
        pending = []
        dirty = [:]
        baselineDirty = false
        onChange([])
        onFailedUnreadChange([])
    }

    func observe(_ sessions: [RemoteSessionSummary], serverTime: String, locallyCreatedIDs: Set<String> = [],
                 checkNewCompletions: Bool = false) {
        if loading {
            pending.append { [weak self] in
                self?.observe(sessions, serverTime: serverTime, locallyCreatedIDs: locallyCreatedIDs,
                              checkNewCompletions: checkNewCompletions)
            }
            return
        }
        guard state != nil else { return }
        if state?.baseline == nil {
            guard let date = RemoteResponseActivityDateParser.date(from: serverTime) else { return }
            state?.baseline = date
            baselineDirty = true
            RemoteSyncDiagnostics.record("session_read_state baseline_created")
        }
        update(sessions, read: false, locallyCreatedIDs: locallyCreatedIDs, checkNewCompletions: checkNewCompletions)
    }

    func forget(sessionID: String) {
        if loading {
            pending.append { [weak self] in self?.forget(sessionID: sessionID) }
            return
        }
        earlyReads = earlyReads.filter { $0.sessionId != sessionID }
        dirty.removeValue(forKey: sessionID)
        if state?.entries.removeValue(forKey: sessionID) != nil {
            publish()
            RemoteSyncDiagnostics.record("session_read_state forgotten kind=session count=1")
        }
    }

    func forget(deviceID: String) {
        if loading {
            pending.append { [weak self] in self?.forget(deviceID: deviceID) }
            return
        }
        earlyReads = earlyReads.filter { $0.deviceId != deviceID }
        let ids = state?.entries.values.filter { $0.deviceId == deviceID }.map(\.sessionId) ?? []
        for id in ids { dirty.removeValue(forKey: id); state?.entries.removeValue(forKey: id) }
        if !ids.isEmpty {
            publish()
            RemoteSyncDiagnostics.record("session_read_state forgotten kind=device count=\(ids.count)")
        }
    }

    func markDisplayed(_ session: RemoteSessionSummary) {
        if loading {
            pending.append { [weak self] in self?.markDisplayed(session) }
            return
        }
        update([session], read: true)
        drainReads()
    }

    // An event can precede the catalog response for the same completion.
    func receive(_ receipt: RemoteReadReceipt, scope: RemoteOwnerScope) {
        guard allowsRemoteReads, self.scope == scope, receipt.isValid else { return }
        if loading {
            pending.append { [weak self] in self?.receive(receipt, scope: scope) }
            return
        }
        let id = receipt.sessionId
        guard let entry = state?.entries[id], entry.completed,
              entry.deviceId == receipt.deviceId, entry.runId == receipt.runId else {
            if earlyReads.count >= 256, !earlyReads.contains(receipt) { earlyReads.removeFirst() }
            earlyReads.insert(receipt)
            return
        }
        guard applyRead(to: entry) else { return }
        publish()
        persist()
    }

    private func applyRead(to current: RemoteSessionReadState.Entry) -> Bool {
        guard current.unread || current.pendingRead else { return false }
        var entry = current
        entry.unread = false
        entry.pendingRead = false
        state?.entries[entry.sessionId] = entry
        dirty[entry.sessionId] = entry
        return true
    }

    // Invalidating the HTTP service cancels requests without delivering their callbacks.
    func cancelReadUpload() {
        upload = nil
        reconciliation = nil
        reconcileAll = false
        checks.removeAll()
        resetRetries()
    }

    private func resetRetries() {
        retryGeneration = UUID()
        deferred.removeAll()
        failures.removeAll()
    }

    func flushReads() {
        resetRetries()
        drainReads()
    }

    private func drainReads() {
        guard allowsRemoteReads, !loading, !replayingPending, upload == nil, let scope, canSync(scope), let sendRead,
              let entries = state?.entries else { return }
        for entry in entries.values where entry.completed && entry.pendingRead {
            guard let receipt = entry.receipt, receipt.isValid, !deferred.contains(receipt) else { continue }
            let token = UUID()
            upload = token
            sendRead(scope, receipt) { [weak self] delivered in
                guard let self, self.upload == token else { return }
                self.upload = nil
                if let current = self.state?.entries[receipt.sessionId], current.deviceId == receipt.deviceId,
                   current.runId == receipt.runId, current.pendingRead {
                    if delivered {
                        self.failures[receipt] = nil
                        self.receive(receipt, scope: scope)
                    } else {
                        self.retryLater(receipt)
                    }
                }
                DispatchQueue.main.async { [weak self] in self?.drainReads() }
            }
            return
        }
    }

    // One unavailable session must not prevent unrelated acknowledgements.
    private func retryLater(_ receipt: RemoteReadReceipt) {
        deferred.insert(receipt)
        let attempt = failures[receipt, default: 0]
        let delays = [2, 8, 30]
        guard attempt < delays.count else { return }
        failures[receipt] = attempt + 1
        let generation = retryGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(delays[attempt])) { [weak self] in
            guard let self, self.retryGeneration == generation else { return }
            self.deferred.remove(receipt)
            self.drainReads()
        }
    }

    // A catalog refresh only covers the visible pages. Query other unread runs
    // by desktop, checking the scope and exact run again after each response.
    func reconcileReads() {
        guard allowsRemoteReads, let scope, canSync(scope), queryReads != nil else { return }
        reconciliationVersion = UUID()
        reconcileAll = true
        drainQueries()
    }

    private func drainQueries() {
        guard allowsRemoteReads, reconciliation == nil, !loading, !replayingPending, let state,
              let scope, canSync(scope), queryReads != nil, reconcileAll || !checks.isEmpty else { return }
        let unread = reconcileAll ? state.entries.values.compactMap { $0.unread ? $0.receipt : nil } : Array(checks)
        reconcileAll = false
        checks.removeAll()
        var batches: [[RemoteReadReceipt]] = []
        for group in Dictionary(grouping: unread.filter(\.isValid), by: \.deviceId).values {
            for offset in stride(from: 0, to: group.count, by: 100) {
                batches.append(Array(group[offset..<min(group.count, offset + 100)]))
            }
        }
        let token = UUID()
        reconciliation = token
        queryNext(scope, batches[...], token, retry: true)
    }

    private func queryNext(_ scope: RemoteOwnerScope, _ batches: ArraySlice<[RemoteReadReceipt]>,
                           _ token: UUID, retry: Bool) {
        guard reconciliation == token else { return }
        guard self.scope == scope, canSync(scope), let queryReads, let batch = batches.first else {
            reconciliation = nil
            drainQueries()
            return
        }
        // Revalidate before each page and retry. A read, deletion or rerun can race an earlier page.
        let requested = batch.filter { receipt in
            guard let entry = state?.entries[receipt.sessionId] else { return false }
            return entry.unread && entry.receipt == receipt
        }
        guard let first = requested.first else {
            DispatchQueue.main.async { [weak self] in
                self?.queryNext(scope, batches.dropFirst(), token, retry: true)
            }
            return
        }
        queryReads(scope, first.deviceId, requested.map(\.sessionId)) { [weak self] result in
            guard let self, self.reconciliation == token, self.scope == scope else { return }
            var changed = false
            for receipt in result ?? [] where requested.contains(receipt) {
                guard let entry = self.state?.entries[receipt.sessionId], entry.receipt == receipt else { continue }
                if self.applyRead(to: entry) { changed = true }
            }
            if changed {
                self.publish()
                self.persist()
            }
            let repeatBatch = result == nil && retry
            DispatchQueue.main.asyncAfter(deadline: .now() + (repeatBatch ? 2 : 0)) { [weak self] in
                self?.queryNext(scope, repeatBatch ? batches : batches.dropFirst(), token, retry: !repeatBatch)
            }
        }
    }

    private func update(_ sessions: [RemoteSessionSummary], read: Bool, locallyCreatedIDs: Set<String> = [],
                        checkNewCompletions: Bool = false) {
        var changed = 0
        for var session in sessions {
            let receipt = session.run.map {
                RemoteReadReceipt(deviceId: session.deviceId, sessionId: session.sessionId, runId: $0.runId)
            }
            if !allowsRemoteReads {
                session.lastReadRunId = nil
            } else if let receipt, session.run?.status == "succeeded", earlyReads.contains(receipt) {
                session.lastReadRunId = receipt.runId
            }
            let previous = checkNewCompletions ? state?.entries[session.sessionId]?.receipt : nil
            if let entry = state?.observe(session, read: read, locallyCreated: locallyCreatedIDs.contains(session.sessionId),
                                          queueRead: allowsRemoteReads) {
                if checkNewCompletions, entry.unread, let receipt = entry.receipt, previous != receipt {
                    checks.insert(receipt)
                }
                dirty[entry.sessionId] = entry
                changed += 1
            }
            if let receipt, session.lastReadRunId == receipt.runId,
               let current = state?.entries[session.sessionId], current.completed,
               current.deviceId == receipt.deviceId, current.runId == receipt.runId {
                earlyReads.remove(receipt)
                // A stale catalog version can still carry a valid acknowledgement for this exact run.
                if applyRead(to: current) { changed += 1 }
            }
        }
        if changed > 0 {
            publish()
            RemoteSyncDiagnostics.record("session_read_state changed source=\(read ? "displayed" : "summary") count=\(changed)")
        }
        persist()
        if checkNewCompletions { drainQueries() }
    }

    private func publish() {
        guard !replayingPending, let state else { return }
        onChange(state.unreadIDs)
        onFailedUnreadChange(state.failedUnreadIDs)
    }

    func retryPersistence() {
        if !loading && state == nil, let scope { configure(scope: scope) }
        else { persist() }
    }

    private func persist() {
        // Replay the whole load backlog before saving. A later queued deletion must
        // remove the dirty entry before any earlier observation can be written back.
        guard !replayingPending, let scope, let baseline = state?.baseline,
              baselineDirty || !dirty.isEmpty else { return }
        let batch = dirty
        let token = generation
        // Submit every state transition immediately to the serial storage queue.
        // In particular, read-after-complete must not wait for a main-queue callback
        // that may be suspended when the app enters the background.
        dirty = [:]
        baselineDirty = false
        let started = ProcessInfo.processInfo.systemUptime
        store.saveReadState(baseline: baseline, entries: Array(batch.values), scope: scope) { [weak self] result in
            guard let self, self.generation == token else { return }
            if case .success = result {
                RemoteSyncDiagnostics.record("session_read_state saved entries=\(batch.count) elapsed_ms=\(RemoteSyncDiagnostics.elapsed(since: started))")
                for (key, value) in batch where self.dirty[key] == value { self.dirty.removeValue(forKey: key) }
            } else {
                self.baselineDirty = true
                for (key, value) in batch where self.state?.entries[key] == value && self.dirty[key] == nil {
                    self.dirty[key] = value
                }
                RemoteSyncDiagnostics.record("session_read_state save_failed")
            }
        }
    }
}
