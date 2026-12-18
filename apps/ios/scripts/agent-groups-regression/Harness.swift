import Foundation
struct Agent { let agentId: String; var name = "Agent" }
struct Session { let sessionId: String; let deviceId: String; let agent: Agent? }
typealias RemoteSessionSummary = Session
// PRODUCTION_FILTERS
struct Device { let deviceId: String; var hasReadAccess = true }
typealias RemoteDesktopDevice = Device
struct Catalog { let items: [Agent]; var syncStatus = "ready"; var defaultAgentId = "main" }
struct Context { let scope: String; let user = "user"; let localDevice = "mobile" }
struct Page { let items: [Session]; let nextCursor: String?; let serverTime = "now" }
enum Failure: Error { case network }
final class Store {
    func saveSessionSummaries(_ items: [Session], scope: String,
                              completion: ((Result<Void, Error>) -> Void)?) {
        completion?(.success(()))
    }
}
enum L10n { static func source(_ value: String) -> String { value } }
enum RemoteRecentSessionPolicy { static let limit = 5 }
final class Service {
    struct Request {
        let deviceId: String; let agentId: String; let cursor: String?; let limit: Int
        let completion: (Result<Page, Error>) -> Void
    }
    var requests: [Request] = []
    func fetchSessions(deviceId: String, agentId: String, cursor: String?, limit: Int, user: String, localDevice: String,
                       completion: @escaping (Result<Page, Error>) -> Void) {
        requests.append(Request(deviceId: deviceId, agentId: agentId, cursor: cursor, limit: limit, completion: completion))
    }
}
final class Model {
    struct AgentFilter { let id: String; let name: String }
    var historyAgentFilters = RemoteHistoryAgentFilters()
    var sessions: [Session] = []
    var recentSessions: [Session] = []
    var drawerAgentFilters = RemoteHistoryAgentFilters()
    var drawerAgentGeneration = 0
    var drawerAgentRefreshNeeded: Set<String> = []
    var loadingDrawerAgentIDs = Set<String>()
    var selectedCreateDevice: Device? = Device(deviceId: "A")
    var drawerAgentDeviceID: String?
    var drawerAgentSessions: [String: [Session]] = [:]
    var drawerAgentCursors: [String: String] = [:]
    var drawerAgentErrors: [String: String] = [:]
    var agentCatalogs = ["A": Catalog(items: [Agent(agentId: "main"), Agent(agentId: "data")]),
                         "B": Catalog(items: [Agent(agentId: "main")])]
    var isActive = true
    var isNetworkAvailable = true
    var context: Context? = Context(scope: "owner1")
    let service = Service()
    let store = Store()
    func observeReadState(_ items: [Session], serverTime: String) {}
    static func message(for error: Error) -> String { "failed" }
    // PRODUCTION_METHODS
}
func item(_ id: String, device: String = "A", agent: String = "main") -> Session {
    Session(sessionId: id, deviceId: device, agent: Agent(agentId: agent))
}
func page(_ items: [Session], cursor: String? = nil) -> Result<Page, Error> {
    .success(Page(items: items, nextCursor: cursor))
}
var checks = 0
func check(_ condition: @autoclosure () -> Bool, _ label: String) {
    precondition(condition(), label); checks += 1; print("PASS: \(label)")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    check(m.service.requests.map(\.agentId) == ["main", "data"], "one scoped request per agent in catalog order")
    m.service.requests[0].completion(page([item("a"), item("a"), item("wrong", device: "B"), item("wrongAgent", agent: "data")], cursor: "p2"))
    m.service.requests[1].completion(page([item("d", agent: "data")]))
    check(m.drawerAgentSessions["main"]?.map(\.sessionId) == ["a"], "deduplicate and exclude other devices/agents")
    check(m.drawerAgentSessions["data"]?.map(\.sessionId) == ["d"], "independent agent results")
    m.loadMoreDrawerAgentSessions("main"); m.loadMoreDrawerAgentSessions("main")
    check(m.service.requests.count == 3 && m.service.requests[2].cursor == "p2", "pagination cursor and duplicate-tap guard")
    m.service.requests[2].completion(.failure(Failure.network))
    check(m.drawerAgentSessions["main"]?.count == 1 && m.drawerAgentCursors["main"] == "p2", "page failure preserves rows and retry cursor")
    m.loadMoreDrawerAgentSessions("main")
    m.service.requests[3].completion(page([item("a"), item("b")], cursor: "p2"))
    check(m.drawerAgentSessions["main"]?.map(\.sessionId) == ["a", "b"] && m.drawerAgentCursors["main"] == nil, "append without duplicates and stop repeated cursor")
    m.refreshDrawerAgentSessions()
    m.service.requests[4].completion(.failure(Failure.network))
    m.loadMoreDrawerAgentSessions("main")
    check(m.service.requests.last?.cursor == nil, "failed refresh retries page one")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    let old = m.service.requests[0]
    m.selectedCreateDevice = Device(deviceId: "B"); m.refreshDrawerAgentSessions()
    old.completion(page([item("stale")]))
    check(m.drawerAgentSessions.isEmpty, "old-device response cannot repopulate new device")
    m.service.requests.last?.completion(page([item("new", device: "B")]))
    check(m.drawerAgentSessions["main"]?.first?.sessionId == "new", "new-device response publishes normally")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    let old = m.service.requests[0]
    m.invalidateDrawerAgentRequests()
    old.completion(page([item("deleted")]))
    check(m.drawerAgentSessions.isEmpty && m.loadingDrawerAgentIDs.isEmpty, "deletion invalidation rejects stale responses and clears loading")
    m.drawerAgentSessions["main"] = [item("private")]
    m.invalidateDrawerAgentRequests(clear: true)
    check(m.drawerAgentSessions.isEmpty && m.drawerAgentDeviceID == nil, "scope suspension clears cached groups")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions(); let old = m.service.requests[0]
    m.context = Context(scope: "owner2"); old.completion(page([item("oldOwner")]))
    check(m.drawerAgentSessions.isEmpty, "old-owner response rejected")
}
do {
    let m = Model(); m.isNetworkAvailable = false; m.refreshDrawerAgentSessions()
    check(m.service.requests.isEmpty && m.drawerAgentErrors.count == 2, "offline groups show retry state without network calls")
    m.isNetworkAvailable = true; m.refreshDrawerAgentSessions()
    check(m.service.requests.count == 2 && m.drawerAgentErrors.isEmpty, "reconnect clears errors and reloads")
    m.agentCatalogs["A"] = Catalog(items: [Agent(agentId: "main")]); m.refreshDrawerAgentSessions()
    check(!m.loadingDrawerAgentIDs.contains("data"), "removed agent no longer loads")
}
do {
    let m = Model()
    m.agentCatalogs["A"] = Catalog(items: [Agent(agentId: "main", name: "Lobster")])
    m.sessions = [item("history-a", agent: "agentA"), item("history-b", agent: "agentB"), item("other", device: "B", agent: "offlineAgent")]
    let device = m.selectedCreateDevice!
    check(Set(m.drawerAgents(on: device).map(\.id)) == ["main", "agentA", "agentB"], "partial catalog includes all same-device historical Agents, excluding offline computer")
    m.refreshDrawerAgentSessions()
    check(Set(m.service.requests.map(\.agentId)) == ["main", "agentA", "agentB"], "historical Agents load their own task groups despite absent creation metadata")
    m.historyAgentFilters.observe(m.sessions)
    m.sessions = []
    check(m.drawerAgents(on: device).count == 3, "history filtering or empty pages cannot remove known Agent groups")
    m.agentCatalogs["A"] = Catalog(items: [Agent(agentId: "main", name: "LobsterAI"), Agent(agentId: "agentA", name: "Renamed A"), Agent(agentId: "empty", name: "No tasks yet")])
    let merged = m.drawerAgents(on: device)
    check(merged.map(\.id) == ["main", "agentA", "empty", "agentB"] && merged[0].name == "主 Agent" && merged[1].name == "Renamed A", "catalog order and fresh names win; main agent displays as 主 Agent and Agents with no tasks remain visible")
    m.selectedCreateDevice = Device(deviceId: "B")
    check(Set(m.drawerAgents(on: m.selectedCreateDevice!).map(\.id)) == ["main", "offlineAgent"], "switching computers never leaks previous Agent groups")
}
do {
    let m = Model(); let device = m.selectedCreateDevice!
    m.drawerAgentFilters.observe([item("older-task", agent: "older-agent")])
    m.historyAgentFilters = RemoteHistoryAgentFilters(); m.sessions = []; m.recentSessions = []
    check(m.drawerAgents(on: device).contains { $0.id == "older-agent" }, "entering history cannot drop previously discovered drawer Agents")
    m.invalidateDrawerAgentRequests(clear: true)
    check(!m.drawerAgents(on: device).contains { $0.id == "older-agent" }, "account reset clears retained historical Agent identities")
}
do {
    let m = Model(); let device = m.selectedCreateDevice!
    m.recentSessions = [item("cached"), item("wrong-device", device: "B"), item("other-agent", agent: "data")]
    m.sessions = [item("cached"), item("older")]
    m.isNetworkAvailable = false; m.refreshDrawerAgentSessions()
    check(m.drawerVisibleSessions(for: "main", on: device).map(\.sessionId) == ["cached", "older"], "offline previews retain cached tasks, deduplicate and isolate device/Agent")
    m.drawerAgentSessions["main"] = []
    check(m.drawerVisibleSessions(for: "main", on: device).isEmpty, "authoritative empty group does not resurrect stale cached tasks")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    m.service.requests[0].completion(page([item("existing")], cursor: "next-page"))
    m.service.requests[1].completion(page([item("other", agent: "data")]))
    m.refreshDrawerAgentSessions()
    check(m.drawerAgentSessions["main"]?.first?.sessionId == "existing" && m.drawerAgentCursors["main"] == "next-page", "background refresh retains rows and show-more entry")
    check(m.service.requests[2].cursor == nil, "background refresh still requests first page")
    m.service.requests[2].completion(.failure(Failure.network))
    check(m.drawerAgentCursors["main"] == "next-page", "failed refresh retains visible pagination state")
    m.invalidateDrawerAgentRequests()
    check(m.drawerAgentRefreshNeeded.contains("main"), "request invalidation preserves required first-page retry")
    m.loadMoreDrawerAgentSessions("main")
    check(m.service.requests.last?.cursor == nil, "retry after failed background refresh does not skip page one")
    m.service.requests.last?.completion(page([item("repaired")], cursor: "new-page"))
    m.loadMoreDrawerAgentSessions("main")
    check(m.service.requests.last?.cursor == "new-page", "successful refresh resumes normal pagination")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    m.service.requests[0].completion(page([item("old-main")]))
    m.service.requests[1].completion(page([]))
    m.refreshDrawerAgentSessions()
    m.service.requests[2].completion(page([]))
    m.service.requests[3].completion(page([item("recovered-task", agent: "data")]))
    check(m.drawerAgentSessions["data"]?.first?.sessionId == "recovered-task", "resynced Agent metadata makes historical task visible in correct group")
    check(m.drawerAgentSessions["main"]?.isEmpty == true, "authoritative refresh removes task from old group")
}
do {
    let m = Model(); m.refreshDrawerAgentSessions()
    m.service.requests[0].completion(page([item("cached")], cursor: "page-two"))
    m.service.requests[1].completion(page([]))
    m.isNetworkAvailable = false; m.refreshDrawerAgentSessions()
    m.isNetworkAvailable = true; m.loadMoreDrawerAgentSessions("main")
    check(m.service.requests.last?.cursor == nil, "retry of refresh rejected while offline starts at page one")
    check(m.drawerAgentCursors["main"] == "page-two", "offline refresh retains visible pagination until success")
}
print("\(checks) Agent group regression checks passed")
