import Foundation
struct RemoteHistoryAgentFilters {}
// PRODUCTION_MODELS
enum L10n { static func source(_ value: String) -> String { value } }
enum AppLog { static let remote = 0; static let renderer = 0 }
enum LogType { case info, debug, error }
func os_log(_ message: String, log: Int, type: LogType, _ args: CVarArg...) {}
enum RemoteDecimalString {
    static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult {
        lhs.compare(rhs, options: .numeric)
    }
}
struct Context { let scope = "account" }
struct Session { let sessionId: String; let deviceId = "desktop" }
struct DeferredCatalog { var sessions: [Session] }
enum RemoteCommandDate {
    static func date(_ value: String) -> Date? { ISO8601DateFormatter().date(from: value) }
}
typealias RemoteSessionSummary = Session
struct Detail { let session: Session }
final class Store {
    var deleted: [String] = []
    var deletedRequests: [String] = []
    func deleteSession(sessionId: String, scope: String, confirmed: Bool) {
        check(confirmed, "server deletion requires a tombstone")
        deleted.append(sessionId)
    }
    func deleteSessionDeletion(requestId: String, scope: String) { deletedRequests.append(requestId) }
    func updateSessionDeletion(_ record: RemotePendingSessionDeletion, scope: String, completion: (() -> Void)?) {}
}
final class Service { func clearArtifactFiles(scope: String, sessionId: String) {} }
final class Realtime { func unsubscribe(sessionId: String) {} }
final class Errors {
    var messages: [String] = []
    func send(_ value: String) { messages.append(value) }
}
final class Harness {
    // PRODUCTION_STATE
    var listDeletionSessionId: String?
    var isDeletingSession = false
    var isActive = true
    var requested: [String] = []
    func requestDeletion(of session: Session, entry: String = "conversation") { requested.append(session.sessionId) }
    var deletionOperations: [String: RemoteSessionDeletionOperation] = [:]
    var deletionLoadingDismissed: Set<String> = []
    var deletionActionsInFlight: Set<String> = []
    var submittingDeletionSessionId: String?
    var pendingDeletions: [String: RemotePendingSessionDeletion] = [:]
    var deletionRequests: [String: RemoteSessionDeletionRequest] = [:]
    var deletionLoadingTimers: [String: Timer] = [:]
    var locallyCreatedSessionIDs: Set<String> = []
    var activeSessionId: String? = "a"
    var navigationSessionId: String? = "a"
    var detail: Detail? = Detail(session: Session(sessionId: "a"))
    var sessions = [Session(sessionId: "a"), Session(sessionId: "b")]
    var recentSessions = [Session(sessionId: "a")]
    var drawerAgentSessions = ["main": [Session(sessionId: "a")]]
    var drawerAgentFilters = RemoteHistoryAgentFilters()
    var drawerAgentRefreshNeeded: Set<String> = []
    var drawerAgentGeneration = 0
    var drawerAgentDeviceID: String? = "desktop"
    var loadingDrawerAgentIDs: Set<String> = ["main"]
    var drawerAgentCursors: [String: String] = [:]
    var drawerAgentErrors: [String: String] = [:]
    var deletionPollInFlight = false
    var deletionPollGeneration = 0
    var deletionReconcileQueued = false
    var deletionReview: RemoteSessionDeletionOperation?
    var recentRequestInFlight = false
    var deferredCatalog: DeferredCatalog? = DeferredCatalog(sessions: [Session(sessionId: "a"), Session(sessionId: "b")])
    var cachedRecentOverflow = [Session(sessionId: "a")]
    var listGeneration = 0
    var listRequestInFlight = true
    var isLoadingList = true
    var recentGeneration = 0
    func removeSessionFromRecentCache(_ id: String) {}
    func reviewDeletion(_ operation: RemoteSessionDeletionOperation) { deletionReview = operation }
    var recentRefreshQueued = false
    var isLoadingRecentSessions = false
    var context: Context? = Context()
    var service = Service()
    var realtime = Realtime()
    var isLoadingDetail = false
    var errorMessage: String?
    var catalogErrorMessage: String?
    var store = Store()
    var deletionStore = Store()
    var detailCommandErrors = Errors()
    var deletionFeedback = Errors()
    var closed = false
    var forgotten: [String] = []
    var scheduled = false
    func reconcileSessionDeletions(resetDelay: Bool) { scheduled = true }
    func closeDetail() { closed = true; activeSessionId = nil; navigationSessionId = nil; detail = nil }
    func refresh() {}
    func forgetReadSession(sessionID: String) { forgotten.append(sessionID) }
    func forgetMemoryDetailCache(sessionId: String) {}
    func scheduleDeletionReconciliation(after: Double) { scheduled = true }
    // PRODUCTION_METHODS
}
func operation(_ state: String, version: String = "1", session: String = "a") -> RemoteSessionDeletionOperation {
    let json = """
    {"operationId":"op","sessionId":"\(session)","deviceId":"desktop","deletionVersion":"1","stateVersion":"\(version)","state":"\(state)","action":"delete","canWithdraw":true,"canConfirm":\(state == "needs_confirmation")}
    """
    return try! JSONDecoder().decode(RemoteSessionDeletionOperation.self, from: Data(json.utf8))
}
func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    if !condition() { fatalError(message) }
}
let context = Context()
for state in ["queued", "running", "needs_confirmation", "blocked", "reconciling"] {
    let h = Harness()
    h.applyDeletionOperation(operation(state), pending: nil, context: context)
    check(!h.closed && h.sessions.count == 2, "\(state) must keep the detail and catalog row")
    check(h.deletionPrompt(for: "a") != nil, "\(state) must show detail feedback")
    check(h.deletionPrompt(for: "b") == nil, "\(state) leaked into another session")
    check(h.scheduled, "\(state) must continue reconciliation")
}
do {
    let h = Harness()
    h.applyDeletionOperation(operation("blocked"), pending: nil, context: context)
    h.applyDeletionOperation(operation("blocked"), pending: nil, context: context)
    check(h.deletionFeedback.messages.count == 1, "polling must not repeat the blocked toast")
    h.reportDeletionError("other", sessionId: "b")
    check(h.deletionFeedback.messages.count == 1, "error leaked into another session")
    h.handleDeletionActionResult(.failure(NSError(domain: "test", code: 1)), expected: operation("blocked"), context: context)
    check(h.deletionFeedback.messages.count == 2 && !h.closed, "failure must toast and remain in detail")
}
do {
    let h = Harness()
    h.applyDeletionOperation(operation("needs_confirmation", version: "2"), pending: nil, context: context)
    h.applyDeletionOperation(operation("running"), pending: nil, context: context)
    check(h.deletionPrompt(for: "a")?.canConfirm == true, "stale state replaced confirmation")
    h.deletionActionsInFlight.insert("op")
    check(h.deletionPrompt(for: "a")?.isSubmitting == true, "action must disable controls")
}
do {
    let h = Harness()
    h.applyDeletionOperation(operation("completed"), pending: nil, context: context)
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    check(h.deletionFeedback.messages == ["任务已删除"], "success must emit a toast after navigation")
    check(h.closed && h.sessions.map(\.sessionId) == ["b"], "success must close detail and remove task")
    check(h.store.deleted == ["a"] && h.forgotten == ["a"], "success must clear cache/read state")
    check(h.deletionPrompt(for: "a") == nil, "success must clear feedback")
    check(h.drawerAgentSessions["main"]?.isEmpty == true && h.drawerAgentGeneration > 0 && h.loadingDrawerAgentIDs.isEmpty,
          "success must remove grouped rows and invalidate in-flight group reads")
}
do {
    let h = Harness(); h.activeSessionId = "b"; h.navigationSessionId = "b"; h.detail = Detail(session: Session(sessionId: "b"))
    h.applyDeletionOperation(operation("completed"), pending: nil, context: context)
    check(!h.closed, "background completion must not close another conversation")
}
do {
    let h = Harness()
    let request = RemoteSessionDeletionRequest(requestId: "req", deviceId: "desktop", expectedControlVersion: "1", expectedDeletionGuard: "1", expectedRunId: nil, action: "delete")
    let pending = RemotePendingSessionDeletion(sessionId: "a", request: request, operation: nil, createdAt: Date(), updatedAt: Date())
    h.pendingDeletions["req"] = pending; h.deletionRequests["a"] = request
    check(h.deletionPrompt(for: "a")?.isWorking == true, "unknown request must retain progress")
    h.applyDeletionOperation(operation("cancelled"), pending: pending, context: context)
    check(!h.closed && h.deletionPrompt(for: "a") == nil && h.deletionRequests.isEmpty, "withdraw must restore detail and allow a fresh request")
}
print("Deletion regression passed: pending states, scoped feedback, failure toast, stale responses, success navigation, withdrawal/retry.")

do {
    let h = Harness()
    h.applyDeletionOperation(operation("queued"), pending: nil, context: context)
    h.handleDeletedSession("a")
    check(!h.closed && h.catalogErrorMessage == nil, "projection disappearance must wait for confirmed deletion and never show a catalog error")
}

do {
    let h = Harness()
    h.applyDeletionOperation(operation("queued"), pending: nil, context: context)
    check(h.isDeletionLoading(for: "a"), "pending deletion must show modal loading")
    check(!h.isDeletionLoading(for: "b"), "modal loading must be scoped to its detail")
    h.reportDeletionError("failed", sessionId: "a")
    check(!h.isDeletionLoading(for: "a"), "failure toast must dismiss blocking loading")
    h.applyDeletionOperation(operation("queued", version: "2"), pending: nil, context: context)
    check(!h.isDeletionLoading(for: "a"), "polling must not redisplay loading after an error")
}

// List entry feedback must not reroute or close the unrelated open conversation.
do {
    let h = Harness()
    h.requestListDeletion(of: "b")
    check(h.requested == ["b"] && h.activeSessionId == "a", "list deletion must not select/read its row")
    h.reportDeletionError("list failure", sessionId: "b")
    check(h.deletionFeedback.messages == ["list failure"], "list entry must receive scoped failures")
    h.applyDeletionOperation(operation("completed", session: "b"), pending: nil, context: context)
    check(!h.closed && h.sessions.map(\.sessionId) == ["a"], "list completion must preserve unrelated detail")
    check(h.deletionFeedback.messages.last == "任务已删除" && h.listDeletionSessionId == nil, "list completion must toast and clear feedback scope")
}
do {
    let h = Harness()
    h.requestListDeletion(of: "missing")
    check(h.requested.isEmpty && h.listDeletionSessionId == nil, "removed rows must not submit")
    h.isDeletingSession = true
    h.requestListDeletion(of: "b")
    check(h.requested.isEmpty, "double submission must not start another delete")
    h.isDeletingSession = false
    h.applyDeletionOperation(operation("queued", session: "b"), pending: nil, context: context)
    h.requestListDeletion(of: "b")
    check(h.requested.isEmpty, "pending deletion must not be submitted again")
}
print("List deletion passed: no navigation, scoped failure/success, removed rows and duplicate requests.")

// Terminal failed/expired operations must clean up local state and allow retry.
for state in ["failed", "expired"] {
    let h = Harness()
    let request = RemoteSessionDeletionRequest(requestId: "req-\(state)", deviceId: "desktop", expectedControlVersion: "1", expectedDeletionGuard: "1", expectedRunId: nil, action: "delete")
    let pending = RemotePendingSessionDeletion(sessionId: "a", request: request, operation: nil, createdAt: Date(), updatedAt: Date())
    h.pendingDeletions[request.requestId] = pending
    h.deletionRequests["a"] = request
    h.applyDeletionOperation(operation(state), pending: h.pendingDeletion(for: operation(state)), context: context)
    check(!h.closed && h.sessions.count == 2, "\(state) must keep session row and detail open")
    check(h.deletionPrompt(for: "a") == nil && !h.isDeletionLoading(for: "a"), "\(state) must clear loading and allow retry")
    check(h.pendingDeletions.isEmpty && h.deletionOperations.isEmpty && h.deletionRequests.isEmpty, "\(state) must clear pending deletion state")
    check(h.deletionStore.deletedRequests == [request.requestId], "\(state) must delete persisted deletion record")
    check(h.deletionFeedback.messages == ["删除未能完成，请重试。"], "\(state) must notify user to retry")
}

// Completed deletion must clean up any unlinked pending records for that session.
do {
    let h = Harness()
    let request = RemoteSessionDeletionRequest(requestId: "req-orphan", deviceId: "desktop", expectedControlVersion: "1", expectedDeletionGuard: "1", expectedRunId: nil, action: "delete")
    let pending = RemotePendingSessionDeletion(sessionId: "a", request: request, operation: nil, createdAt: Date(), updatedAt: Date())
    h.pendingDeletions[request.requestId] = pending
    h.deletionRequests["a"] = request
    h.applyDeletionOperation(operation("completed"), pending: nil, context: context)
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    check(h.pendingDeletions.isEmpty && h.deletionStore.deletedRequests == ["req-orphan"], "completed must purge orphan pending deletion records")
}

// Definite rejection or missing server request (404) must abandon local zombie record cleanly.
do {
    let h = Harness()
    let request = RemoteSessionDeletionRequest(requestId: "req-404", deviceId: "desktop", expectedControlVersion: "4", expectedDeletionGuard: "3", expectedRunId: nil, action: "delete")
    let pending = RemotePendingSessionDeletion(sessionId: "b", request: request, operation: nil, createdAt: Date(), updatedAt: Date())
    h.pendingDeletions[request.requestId] = pending
    h.deletionRequests["b"] = request
    h.listDeletionSessionId = "b"
    check(h.isDeletionLoading(for: "b"), "submitted list deletion must show loading before failure")
    h.abandonPendingDeletion(pending, context: context, message: "会话状态已变化")
    check(h.pendingDeletions.isEmpty && h.deletionRequests.isEmpty, "abandon must remove zombie request")
    check(h.deletionStore.deletedRequests == ["req-404"], "abandon must delete SQLite record")
    check(h.listDeletionSessionId == nil && !h.isDeletionLoading(for: "b"), "abandon must clear list loading state")
    check(h.deletionFeedback.messages == ["会话状态已变化"], "abandon must still emit scoped list toast before clearing scope")
}

// Missing operation (404) must stop polling and release UI.
do {
    let h = Harness()
    let op = operation("queued", version: "1", session: "a")
    let request = RemoteSessionDeletionRequest(requestId: "req-op-404", deviceId: "desktop", expectedControlVersion: "1", expectedDeletionGuard: "1", expectedRunId: nil, action: "delete")
    let pending = RemotePendingSessionDeletion(sessionId: "a", request: request, operation: op, createdAt: Date(), updatedAt: Date())
    h.pendingDeletions[request.requestId] = pending
    h.deletionRequests["a"] = request
    h.deletionOperations[op.operationId] = op
    h.abandonMissingDeletionOperation(operationId: op.operationId, sessionId: "a", pending: pending, context: context)
    check(h.deletionOperations.isEmpty && h.pendingDeletions.isEmpty && h.deletionRequests.isEmpty, "missing operation must clear all deletion state")
    check(h.deletionStore.deletedRequests == ["req-op-404"], "missing operation must delete SQLite record")
    check(h.deletionFeedback.messages == ["删除未能完成，请重试。"], "missing operation must emit retry toast")
}

// Loading observation timeout must dismiss the blocking modal while preserving background reconciliation.
do {
    let h = Harness()
    h.applyDeletionOperation(operation("queued"), pending: nil, context: context)
    check(h.isDeletionLoading(for: "a"), "queued deletion starts with modal loading")
    check(h.deletionLoadingTimers["a"] != nil, "queued deletion must arm loading observation timer")
    h.handleDeletionLoadingTimeout(for: "a")
    check(!h.isDeletionLoading(for: "a"), "timeout must release blocking modal")
    check(h.deletionPrompt(for: "a") != nil, "timeout must keep background deletion prompt active")
    check(h.deletionFeedback.messages == ["删除请求已受理，电脑将自动执行，无需在电脑上确认。"], "timeout must inform user deletion continues in background")
}
print("Zombie cleanup, terminal failures, and timeout release passed.")

do {
    let h = Harness()
    h.handleDeletedSession("a")
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    check(h.closed && h.store.deleted == ["a"], "desktop deletion must close the active task")
    check(h.sessions.map(\.sessionId) == ["b"] && h.deferredCatalog?.sessions.map(\.sessionId) == ["b"],
          "deferred catalog must not restore a deleted task")
    check(h.cachedRecentOverflow.isEmpty && h.listGeneration > 0 && !h.listRequestInFlight && !h.isLoadingList,
          "cached overflow and in-flight catalog must not restore a deleted task")
}
do {
    let h = Harness()
    h.applyDeletionOperation(operation("queued"), pending: nil, context: context)
    h.handleDeletedSession("a")
    h.deletionPollInFlight = true
    h.handleDeletionActionResult(.success(operation("cancelled", version: "2")), expected: operation("queued"), context: context)
    check(!h.closed && h.store.deleted.isEmpty && h.forgotten.isEmpty, "withdrawal preserves detail and read state")
    check(!h.deletionPollInFlight && h.deletionPollGeneration > 0, "withdrawal supersedes an older poll")
}
print("Deletion regression passed for desktop removal, deferred pages and withdrawal after a delayed read.")
