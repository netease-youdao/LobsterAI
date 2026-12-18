import Foundation
import Combine

/// Only receipt metadata lives here. Settings text stays in the page-scoped reader.
struct RemoteSettingsConversationPage: Decodable {
    struct Receipt: Decodable, Equatable {
        struct ResultValue: Decodable, Equatable { let revision: String; let effect: String? }
        struct Failure: Decodable, Equatable { let reason: String? }
        let operationId: String
        let source: String
        let type: String
        let commandId: String
        let sessionId: String
        let runId: String
        let section: RemoteAgentSettingsSection
        let status: String
        let statusVersion: String
        let result: ResultValue?
        let error: Failure?
        let updatedAt: String

        var isApplied: Bool { status == "applied" && result?.effect == "future_safe_boundary" && result?.revision.isEmpty == false }
        var isTerminal: Bool { ["applied", "rejected", "expired", "conflict", "failed"].contains(status) }
    }
    let items: [Receipt]
    let nextCursor: String?
}

final class RemoteSettingsConversation: ObservableObject {
    struct Target: Equatable {
        let deviceID: String
        let agentID: String
        let section: RemoteAgentSettingsSection
    }
    enum Phase { case draft, working, updated, noChange, failed, unconfirmed }
    private struct Command {
        var sessionID: String?
        var runID: String?
        var rejected = false
    }
    typealias Fetch = (String, String?, @escaping (Result<RemoteSettingsConversationPage, Error>) -> Void) -> Void
    @Published private(set) var target: Target?
    @Published private(set) var sessionID: String?
    @Published private(set) var phase: Phase = .draft
    @Published private(set) var receipts: [RemoteSettingsConversationPage.Receipt] = []
    @Published private(set) var isChecking = false
    @Published private(set) var checkFailed = false
    private var commands: [String: Command] = [:]
    private var commandOrder: [String] = []
    private var terminalRuns = Set<String>()
    private var fetch: Fetch?
    private var generation = 0
    private var timer: DispatchWorkItem?
    private var watchdog: DispatchWorkItem?
    private var foreground = true
    private var deadline: TimeInterval = 0
    private var completed = false
    private let pollInterval: TimeInterval
    private let pollLifetime: TimeInterval

    init(pollInterval: TimeInterval = 3, pollLifetime: TimeInterval = 60) {
        self.pollInterval = pollInterval; self.pollLifetime = pollLifetime
    }

    var hasUnfinishedConversation: Bool { !completed && !commands.isEmpty && phase != .noChange && phase != .failed }
    var revisionSignature: String { receipts.filter(\.isApplied).map { $0.operationId + ":" + $0.statusVersion }.sorted().joined(separator: "|") }
    func matches(deviceID: String, agentID: String) -> Bool {
        target?.deviceID == deviceID && target?.agentID == agentID
    }
    func revision(for section: RemoteAgentSettingsSection) -> String? {
        receipts.filter { $0.section == section && $0.isApplied }
            .max { $0.updatedAt < $1.updatedAt }?.result?.revision
    }

    func begin(target: Target, sessionID: String?, fetch: @escaping Fetch) {
        clear()
        self.target = target; self.sessionID = sessionID; self.fetch = fetch
        phase = .draft
    }
    func clear() {
        suspend()
        target = nil; sessionID = nil; receipts = []; commands = [:]; commandOrder = []
        terminalRuns = []; fetch = nil; completed = false; checkFailed = false; phase = .draft
    }
    private func suspend() {
        generation += 1
        timer?.cancel(); timer = nil; watchdog?.cancel(); watchdog = nil
        isChecking = false
    }
    func setForeground(_ value: Bool) {
        foreground = value
        if value { refresh() } else { suspend() }
    }

    /// Called only for an actual user-submitted create/send command, before transport.
    func track(commandID: String, deviceID: String, agentID: String, sessionID: String?) {
        guard matches(deviceID: deviceID, agentID: agentID),
              self.sessionID == nil || self.sessionID == sessionID, commands[commandID] == nil else { return }
        if self.sessionID == nil { self.sessionID = sessionID }
        completed = false
        commands[commandID] = Command(sessionID: sessionID)
        commandOrder.append(commandID)
        phase = .working
        refresh()
    }
    func observe(commandID: String, sessionID: String?, runID: String?, rejected: Bool) {
        guard var command = commands[commandID] else { return }
        if let sessionID {
            guard self.sessionID == nil || self.sessionID == sessionID else { return }
            self.sessionID = sessionID; command.sessionID = sessionID
        }
        if let runID { command.runID = runID }
        command.rejected = rejected
        let changed = commands[commandID]?.sessionID != command.sessionID || commands[commandID]?.runID != command.runID || commands[commandID]?.rejected != rejected
        commands[commandID] = command
        if changed { refresh() }
    }
    func observeRun(sessionID: String, runID: String, terminal: Bool) {
        guard self.sessionID == sessionID, terminal, terminalRuns.insert(runID).inserted else { return }
        refresh()
    }

    func refresh() {
        guard foreground, target != nil, !commands.isEmpty else { return }
        suspend()
        checkFailed = false
        deadline = ProcessInfo.processInfo.systemUptime + pollLifetime
        check()
    }
    private func check() {
        guard foreground, !isChecking, let fetch else { return }
        let current = generation
        isChecking = true
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.generation == current else { return }
            self.suspend(); self.checkFailed = true; self.phase = .unconfirmed
        }
        watchdog = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + min(30, pollLifetime), execute: timeout)
        // Freeze terminal evidence before the request: an empty page fetched before
        // a run finished cannot prove that run produced no settings operation.
        let snapshot = commandOrder.compactMap { id in commands[id].map { (id, $0) } }
        let finishedRuns = terminalRuns
        var collected: [RemoteSettingsConversationPage.Receipt] = []
        func finish(_ error: Error?) {
            guard self.generation == current else { return }
            self.watchdog?.cancel(); self.watchdog = nil; self.isChecking = false
            if error != nil {
                self.checkFailed = true; self.phase = .unconfirmed
                return
            }
            self.checkFailed = false
            // A successful empty response must not erase previously observed evidence.
            var merged = Dictionary(uniqueKeysWithValues: self.receipts.map { ($0.operationId, $0) })
            for receipt in collected {
                if let old = merged[receipt.operationId], Self.compareVersion(receipt.statusVersion, old.statusVersion) < 0 { continue }
                merged[receipt.operationId] = receipt
            }
            self.receipts = merged.values.sorted { $0.operationId < $1.operationId }
            let allEnded = snapshot.allSatisfy { $0.1.rejected || $0.1.runID.map(finishedRuns.contains) == true }
            let pending = self.receipts.contains { !$0.isTerminal }
            if allEnded && !pending {
                if self.receipts.contains(where: \.isApplied) { self.phase = .updated; self.completed = true }
                else if self.receipts.isEmpty && !snapshot.contains(where: { $0.1.rejected }) { self.phase = .noChange }
                else { self.phase = .failed }
                return
            }
            guard ProcessInfo.processInfo.systemUptime < self.deadline else { self.phase = .unconfirmed; return }
            self.phase = .working
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.generation == current else { return }
                self.check()
            }
            self.timer = work
            DispatchQueue.main.asyncAfter(deadline: .now() + self.pollInterval, execute: work)
        }
        func nextCommand(_ index: Int) {
            guard self.generation == current else { return }
            guard index < snapshot.count else { finish(nil); return }
            let (id, command) = snapshot[index]
            guard !command.rejected, let session = command.sessionID else { nextCommand(index + 1); return }
            var cursors = Set<String>()
            func page(_ cursor: String?, count: Int) {
                fetch(id, cursor) { [weak self] result in
                    DispatchQueue.main.async {
                        guard let self, self.generation == current else { return }
                        switch result {
                        case .failure(let error): finish(error)
                        case .success(let response):
                            guard response.items.allSatisfy({ receipt in
                                receipt.commandId == id && receipt.sessionId == session &&
                                (command.runID == nil || receipt.runId == command.runID) &&
                                receipt.source == "conversation" && receipt.type == "conversation_update" &&
                                [.identity, .memory, .userProfile].contains(receipt.section) &&
                                !receipt.operationId.isEmpty && !receipt.statusVersion.isEmpty &&
                                receipt.statusVersion.utf8.allSatisfy { (48...57).contains($0) } &&
                                (receipt.status != "applied" || receipt.isApplied)
                            }), Set(response.items.map(\.operationId)).count == response.items.count else {
                                finish(RemoteAgentSettingsFailure(reason: "INVALID_RECEIPT")); return
                            }
                            collected += response.items
                            if let next = response.nextCursor {
                                guard !next.isEmpty, next.count <= 4096, count < 10, cursors.insert(next).inserted else {
                                    finish(RemoteAgentSettingsFailure(reason: "INVALID_RECEIPT")); return
                                }
                                page(next, count: count + 1)
                            } else { nextCommand(index + 1) }
                        }
                    }
                }
            }
            page(nil, count: 1)
        }
        nextCommand(0)
    }
    private static func compareVersion(_ lhs: String, _ rhs: String) -> Int {
        let l = String(lhs.drop(while: { $0 == "0" })), r = String(rhs.drop(while: { $0 == "0" }))
        if l.count != r.count { return l.count < r.count ? -1 : 1 }
        return l == r ? 0 : (l < r ? -1 : 1)
    }
}
