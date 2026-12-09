import Foundation
import os.log

// Controlled boundaries only; pagination and callback wiring are extracted from production.
enum AppLog { static let renderer = OSLog.disabled; static let remote = OSLog.disabled }
enum L10n { static func source(_ text: String) -> String { text } }
struct Item { let id: String; var revision = "1" }
struct Session { var sessionId = "session" }
struct Cache {
    var session = Session()
    var messages = [Item(id: "latest")]
    var tools: [String] = []
    var messageTombstones: [String: String] = [:]
    var messagesBeforeCursor: String? = "page-0"
    var toolsNextCursor: String?
    var lastAppliedSeq = "0"
}
typealias RemoteMessagePage = Page
struct Page {
    var items: [Item] = []
    var tools: [String] = []
    var beforeCursor: String?
    var toolsNextCursor: String?
}
enum RemoteDecimalString {
    static func successor(of value: String) -> String? { Int(value).map { String($0 + 1) } }
    static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult? {
        guard let a = Int(lhs), let b = Int(rhs) else { return nil }
        return a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
    }
}
enum RemoteSessionMerge {
    static func messages(_ a: [Item], incoming b: [Item]) -> [Item] {
        var result = a
        for item in b where !result.contains(where: { $0.id == item.id }) { result.append(item) }
        return result
    }
    static func tools(_ a: [String], incoming b: [String]) -> [String] { a + b }
}
struct Context { let user = 1; let localDevice = 1; let scope = 1 }
typealias RemoteSessionCache = Cache
final class Service {
    struct Request { let cursor: String?; let completion: (Result<Page, Error>) -> Void }
    var requests: [Request] = []
    func fetchMessages(sessionId: String, beforeCursor: String?, user: Int, localDevice: Int,
                       completion: @escaping (Result<Page, Error>) -> Void) {
        requests.append(Request(cursor: beforeCursor, completion: completion))
    }
}
final class Store {
    var writes: [(Bool) -> Void] = []
    func persistSessionCache(_ cache: Cache, scope: Int, completion: @escaping (Result<Void, Error>) -> Void) {
        writes.append { success in
            completion(success ? .success(()) : .failure(NSError(domain: "disk", code: 1)))
        }
    }
}
final class ErrorChannel {
    var values: [String] = []
    func send(_ value: String) { values.append(value) }
}
final class Realtime {
    var resumed: [(String, String)] = []
    func resumeSubscriptionAfterReplay(sessionId: String, lastAppliedSeq: String) {
        resumed.append((sessionId, lastAppliedSeq))
    }
}
struct Event { let seq: String; var sessionId = "session"; var eventType = "message.upsert" }
enum DiagnosticLog {
    enum Category { case remote }
    static func record(_ message: String, category: Category) {}
}
enum RemoteSessionEventReducer {
    enum Result { case applied(Cache), needsMessage(String, String), rebuild, invalid, deleted }
    static func reduce(_ event: Event, into cache: Cache) -> Result {
        var updated = cache
        updated.messages.append(Item(id: "live-\(event.seq)"))
        updated.lastAppliedSeq = event.seq
        return .applied(updated)
    }
}
// PRODUCTION_STATE
final class Harness {
    var isActive = true, isReadForeground = true, isNetworkAvailable = true, isShowingCachedData = false
    var areSnapshotDependentReadsSuspended = false, historyPageInFlight = false
    var snapshotInFlight = false, isApplyingEvent = false, gapInFlight = false
    var historyPageIsCommitting = false
    var pendingHistoryPage: (() -> Void)?
    var isLoadingHistory = false, isResolvingShortHistory = false
    var snapshotRefreshQueued = false, snapshotInvalidationQueued = false
    var activeSessionId: String? = "session"
    var detail: Cache? = Cache()
    var context: Context? = Context()
    var detailGeneration = 1
    var replayRecovery: (sessionId: String, generation: Int)?
    let realtime = Realtime()
    var sessionReadRequestGate = RemoteSessionReadRequestGate()
    var historyPagination = RemoteHistoryPagination()
    var historyContinuation: DispatchWorkItem?
    var errorMessage: String?
    let service = Service(), detailHistoryErrors = ErrorChannel()
    let store = Store()
    var diskWrites: [(Bool) -> Void] { store.writes }
    var detailMutationInFlight = false
    var pendingDetailMutations: [() -> Void] = []
    var snapshots: [Bool] = []
    var bufferedEvents: [String: (Event, Int)] = [:]
    var bufferedBytes = 0
    var eventWrites: [() -> Void] = []
    static func message(for error: Error) -> String { "failed" }
    static func requiresSnapshotReset(_ error: Error) -> Bool { (error as NSError).code == 47015 }
    func auditArtifactBlocks(in cache: Cache) {}
    func observeReadState(_ sessions: [Session], serverTime: String) {}
    func reconcileQuestionResponseLocks(with cache: Cache) {}
    func reconcileOptimisticCreate(in cache: Cache) {}
    func commitEvent(_ cache: Cache, event: Event) {
        eventWrites.append { [weak self] in
            guard let self else { return }
            self.detail = cache; self.isApplyingEvent = false; self.resumeDetailWork()
        }
    }
    func resolveMessageReference(event: Event, messageId: String, revision: String) { preconditionFailure() }
    func fillGap(afterSeq: String) { gapInFlight = true }
    func handleDeletedSession(_ id: String) { close() }
    func rebuildSnapshot(sessionId: String, generation: Int, invalidatingDependentReads: Bool) {
        snapshots.append(invalidatingDependentReads)
    }
    func close() {
        isActive = false; detailGeneration += 1
        cancelDetailMutations()
        historyContinuation?.cancel(); historyContinuation = nil
        historyPageInFlight = false; isLoadingHistory = false
    }
    // PRODUCTION_METHODS
}
func check(_ condition: @autoclosure () -> Bool, _ description: String) {
    precondition(condition(), description)
}
func pump(_ seconds: TimeInterval = 0.08) {
    RunLoop.main.run(until: Date().addingTimeInterval(seconds))
}
func test(_ name: String, _ body: () -> Void) { body(); print("PASS: \(name)") }

test("replay resumes exactly once after HTTP catch-up and durable event commits") {
    let h = Harness()
    h.replayRecovery = ("session", 1)
    h.gapInFlight = true
    h.bufferedEvents["1"] = (Event(seq: "1"), 1)
    h.bufferedEvents["2"] = (Event(seq: "2"), 1)
    h.bufferedBytes = 2
    h.drainEvents()
    check(h.eventWrites.isEmpty && h.realtime.resumed.isEmpty, "HTTP catch-up still in flight")
    h.gapInFlight = false
    h.drainEvents()
    check(h.realtime.resumed.isEmpty, "first event not persisted")
    h.eventWrites.removeFirst()()
    check(h.realtime.resumed.isEmpty, "second event not persisted")
    h.eventWrites.removeFirst()()
    check(h.realtime.resumed.count == 1 && h.realtime.resumed[0].1 == "2", "resume from durable cursor")
    h.drainEvents()
    check(h.realtime.resumed.count == 1, "no duplicate resume")
}

test("replay waits for disk mutations and rejects a stale session generation") {
    let h = Harness()
    h.replayRecovery = ("session", 1)
    h.historyPageIsCommitting = true
    h.drainEvents()
    check(h.realtime.resumed.isEmpty, "history commit still in flight")
    h.historyPageIsCommitting = false
    h.detailMutationInFlight = true
    h.drainEvents()
    check(h.realtime.resumed.isEmpty, "detail mutation still in flight")
    h.detailMutationInFlight = false
    h.detailGeneration += 1
    h.drainEvents()
    check(h.realtime.resumed.isEmpty, "late recovery belongs to an old detail")
}

test("history entry automatically traverses 14 pages, including empty pages and one-message pages") {
    let h = Harness()
    h.detail?.messages = (0..<50).map { Item(id: "fragment-\($0)") }
    h.resumeConversationHistoryIfNeeded(); pump()
    for index in 0..<14 {
        check(h.service.requests.count == index + 1, "automatic request missing at \(index)")
        let next = index == 13 ? nil : "page-\(index + 1)"
        h.service.requests[index].completion(.success(Page(items: index % 3 == 0 ? [] : [Item(id: "old-\(index)")], beforeCursor: next)))
        check(h.historyPageInFlight, "must hold page until disk commit")
        check(!h.startEarlierMessageLoad(automatically: false), "duplicate request while saving")
        h.diskWrites[index](true)
        check(h.isLoadingHistory == (next != nil), "loading/scroll anchor should span pagination")
        pump()
    }
    check(h.detail?.messages.count == 59, "lost messages")
    check(h.detail?.messagesBeforeCursor == nil, "not exhausted")
    check(h.service.requests.count == 14, "extra request after end")
    h.close()
}
test("one manual pull completes subsequent pages automatically") {
    let h = Harness(); check(h.loadEarlierMessages(), "manual load")
    h.service.requests[0].completion(.success(Page(items: [Item(id: "older")], beforeCursor: "page-1")))
    h.diskWrites[0](true); pump()
    check(h.service.requests.count == 2, "stopped after one visible message")
    h.service.requests[1].completion(.success(Page(beforeCursor: nil))); h.diskWrites[1](true)
    check(!h.isLoadingHistory, "spinner stuck"); h.close()
}
test("event and snapshot gates prevent concurrent history work and resume automatically") {
    let h = Harness(); h.isApplyingEvent = true
    h.resumeConversationHistoryIfNeeded(); pump()
    check(h.service.requests.isEmpty, "history raced event")
    h.isApplyingEvent = false; pump(0.3)
    check(h.service.requests.count == 1, "history did not resume")
    h.snapshotRefreshQueued = true
    h.resumeDetailWork(); check(h.snapshots.isEmpty, "snapshot raced history network request")
    h.service.requests[0].completion(.success(Page(beforeCursor: "page-1")))
    h.snapshotInvalidationQueued = true
    h.resumeDetailWork(); check(h.snapshots.isEmpty, "snapshot raced disk commit")
    h.diskWrites[0](true)
    check(h.snapshots == [true], "queued invalidation lost")
    check(!h.historyPageInFlight, "page gate stuck"); h.close()
}
test("closed or switched sessions ignore delayed network and persistence replies") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.close(); h.detail = Cache(session: Session(sessionId: "other"))
    h.service.requests[0].completion(.success(Page(items: [Item(id: "wrong-session")], beforeCursor: nil)))
    check(h.diskWrites.isEmpty, "old session persisted")
    let second = Harness(); check(second.loadEarlierMessages(), "load")
    second.service.requests[0].completion(.success(Page(items: [Item(id: "old")], beforeCursor: nil)))
    second.close(); second.detail = Cache(session: Session(sessionId: "other")); second.diskWrites[0](true)
    check(second.detail?.session.sessionId == "other", "old disk callback published")
}
test("cursor invalidation cancels stale replies and rebuilds the snapshot") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.sessionReadRequestGate.invalidate()
    h.service.requests[0].completion(.success(Page(items: [Item(id: "stale")], beforeCursor: nil)))
    check(h.diskWrites.isEmpty, "stale cursor applied"); h.close()
    let second = Harness(); check(second.loadEarlierMessages(), "load")
    second.service.requests[0].completion(.failure(NSError(domain: "test", code: 47015)))
    check(second.snapshots == [true], "did not rebuild invalid cursor")
    check(!second.historyPageInFlight, "invalid cursor blocked recovery"); second.close()
}
test("cursor loops stop without discarding the retry cursor or claiming complete history") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.service.requests[0].completion(.success(Page(beforeCursor: "page-0"))); h.diskWrites[0](true); pump()
    check(h.historyPagination.isBlocked, "loop not stopped")
    check(h.detail?.messagesBeforeCursor == "page-0", "loop falsely marked exhausted")
    check(h.service.requests.count == 1, "loop requested again")
    check(h.errorMessage != nil, "loop silently hid incomplete history")
    check(h.loadEarlierMessages(), "manual retry blocked"); h.close()
}
test("failed storage preserves the old cursor and schedules a bounded retry") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.service.requests[0].completion(.success(Page(items: [Item(id: "old")], beforeCursor: nil)))
    h.diskWrites[0](false)
    check(h.detail?.messagesBeforeCursor == "page-0", "failed write advanced cursor")
    check(h.historyPagination.failures == 1 && h.historyContinuation != nil, "retry not scheduled")
    check(!h.historyPageInFlight, "failure stuck in flight"); h.close()
}
test("tombstones are respected and pagination still advances") {
    let h = Harness(); h.detail?.messageTombstones["deleted"] = "5"
    check(h.loadEarlierMessages(), "load")
    h.service.requests[0].completion(.success(Page(items: [Item(id: "deleted", revision: "4")], beforeCursor: "page-1")))
    h.diskWrites[0](true); pump()
    check(h.detail?.messages.contains(where: { $0.id == "deleted" }) == false, "deleted message restored")
    check(h.service.requests.count == 2, "filtered page stopped history"); h.close()
}
test("offline and paused pages do not start requests; delayed continuation cannot cross generations") {
    let h = Harness(); h.isNetworkAvailable = false; h.resumeConversationHistoryIfNeeded(); pump()
    check(h.service.requests.isEmpty, "offline request")
    h.isNetworkAvailable = true; h.resumeConversationHistoryIfNeeded(); h.close(); pump()
    check(h.service.requests.isEmpty, "late timer opened old session")
}

test("live replies continue during history fetch and neither write overwrites the other") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.bufferedEvents["1"] = (Event(seq: "1"), 1); h.bufferedBytes = 1
    h.drainEvents()
    check(h.eventWrites.count == 1 && h.isApplyingEvent, "history fetch blocked live reply")
    h.service.requests[0].completion(.success(Page(items: [Item(id: "older")], beforeCursor: "page-1")))
    check(h.diskWrites.isEmpty && h.pendingHistoryPage != nil, "history raced event commit")
    h.eventWrites[0]()
    check(h.diskWrites.count == 1 && h.historyPageIsCommitting, "parked history did not resume")
    h.bufferedEvents["2"] = (Event(seq: "2"), 1); h.bufferedBytes = 1
    h.drainEvents(); check(h.eventWrites.count == 1, "live event raced history commit")
    h.diskWrites[0](true)
    check(h.eventWrites.count == 2, "live event did not resume")
    h.eventWrites[1](); pump()
    check(Set(h.detail!.messages.map(\.id)) == Set(["latest", "older", "live-1", "live-2"]), "history or live content lost")
    check(h.detail?.lastAppliedSeq == "2", "event sequence regressed")
    check(h.service.requests.count == 2, "history did not continue"); h.close()
}
test("background pauses pagination and foreground resumes it") {
    let h = Harness(); h.isReadForeground = false
    h.resumeConversationHistoryIfNeeded(); pump()
    check(h.service.requests.isEmpty, "background request")
    h.isReadForeground = true; h.resumeConversationHistoryIfNeeded(); pump()
    check(h.service.requests.count == 1, "foreground did not resume"); h.close()
}

test("tool reply queued during history commit preserves both tools and the advanced cursor") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.service.requests[0].completion(.success(Page(items: [Item(id: "older")], beforeCursor: "page-1")))
    h.persistAndPublish(generation: h.detailGeneration, readToken: h.sessionReadRequestGate.token,
                        update: { $0.tools.append("new-tool") })
    check(h.diskWrites.count == 1, "two full-cache writes overlapped")
    h.diskWrites[0](true)
    check(h.diskWrites.count == 2, "queued tools did not start")
    h.diskWrites[1](true)
    check(h.detail?.tools == ["new-tool"], "tool lost")
    check(h.detail?.messages.contains(where: { $0.id == "older" }) == true, "tools overwrote history")
    check(h.detail?.messagesBeforeCursor == "page-1", "tools restored old cursor")
    h.close()
}
test("history returned during auxiliary write waits and merges the latest cache") {
    let h = Harness(); check(h.loadEarlierMessages(), "load")
    h.persistAndPublish(generation: h.detailGeneration, readToken: h.sessionReadRequestGate.token,
                        update: { $0.tools.append("new-tool") })
    h.service.requests[0].completion(.success(Page(items: [Item(id: "older")], beforeCursor: nil)))
    check(h.diskWrites.count == 1, "history raced tools")
    h.diskWrites[0](true); check(h.diskWrites.count == 2, "history did not resume")
    h.diskWrites[1](true)
    check(h.detail?.tools == ["new-tool"], "history overwrote tools")
    check(h.detail?.messages.contains(where: { $0.id == "older" }) == true, "history lost")
    check(h.detail?.messagesBeforeCursor == nil, "history cursor not committed")
    h.close()
}
test("supplementary reads wait for live-event commits and do not regress the event sequence") {
    let h = Harness()
    h.bufferedEvents["1"] = (Event(seq: "1"), 1); h.bufferedBytes = 1; h.drainEvents()
    h.persistAndPublish(generation: h.detailGeneration, readToken: h.sessionReadRequestGate.token,
                        update: { $0.tools.append("tool-after-event") })
    check(h.diskWrites.isEmpty, "supplementary read raced event")
    h.eventWrites[0](); check(h.diskWrites.count == 1, "supplementary read did not resume")
    h.bufferedEvents["2"] = (Event(seq: "2"), 1); h.bufferedBytes = 1; h.drainEvents()
    check(h.eventWrites.count == 1, "event raced supplementary commit")
    h.diskWrites[0](true); check(h.eventWrites.count == 2, "event did not resume")
    h.eventWrites[1]()
    check(h.detail?.lastAppliedSeq == "2", "sequence regressed")
    check(h.detail?.tools == ["tool-after-event"], "event overwrote tool")
    check(h.detail?.messages.contains(where: { $0.id == "live-1" }) == true, "live reply lost")
    h.close()
}
test("session switch cancels queued detail writes and ignores old disk callbacks") {
    let h = Harness()
    h.persistAndPublish(generation: h.detailGeneration, readToken: h.sessionReadRequestGate.token,
                        update: { $0.tools.append("old-1") })
    h.persistAndPublish(generation: h.detailGeneration, readToken: h.sessionReadRequestGate.token,
                        update: { $0.tools.append("old-2") })
    h.close(); h.detail = Cache(session: Session(sessionId: "new")); h.diskWrites[0](true)
    check(h.detail?.session.sessionId == "new" && h.detail?.tools.isEmpty == true, "old cache published")
    check(h.diskWrites.count == 1 && h.pendingDetailMutations.isEmpty, "old queued write executed")
}

test("persistent invalid cursors stop after three automatic snapshot recoveries") {
    let h = Harness()
    for index in 0..<4 {
        check(h.startEarlierMessageLoad(automatically: true), "retry unexpectedly refused")
        h.service.requests[index].completion(.failure(NSError(domain: "test", code: 47015)))
        if index < 3 { h.cancelHistoryLoading(preservingRecoveryBudget: true) }
    }
    check(h.snapshots.count == 3, "unbounded snapshot recovery")
    check(h.historyPagination.isBlocked && h.errorMessage != nil, "persistent failure hidden")
    check(!h.startEarlierMessageLoad(automatically: true), "automatic loop continued")
    check(h.loadEarlierMessages(), "manual recovery unavailable")
    h.close()
}
