import Foundation
struct RemoteDesktopDevice { let deviceId: String }
struct Agent { let agentId: String; var kind = "custom"; var canCreate = true }
typealias RemoteAgentCatalogItem = Agent
struct Catalog { let items: [Agent]; var defaultAgentId = "main"; var syncStatus = "ready" }
struct Context { var scope = "owner" }
enum L10n { static func source(_ text: String) -> String { text } }
struct Draft { let text: String }
enum AppLog { static let renderer = "renderer" }
enum LogType { case info, debug }
func os_log(_ value: String, log: String, type: LogType, _ args: CVarArg...) {}
enum AppAnalytics {
    enum Event { case agent }; enum Key { case agentKind, entry }
    static func record(_ event: Event, _ values: [Key: String]) {}
}
enum RemoteAuthService { static func ownerKey(for user: String) -> String { user } }
final class Preferences { func saveSelectedDeviceId(_ id: String, ownerKey: String) {} }
final class Store {
    var saved: [String: String] = [:]
    var callbacks: [(Result<String?, Error>) -> Void] = []
    func saveSelectedAgentId(_ id: String, deviceId: String, scope: String) { saved[deviceId] = id }
    func loadSelectedAgentId(deviceId: String, scope: String, completion: @escaping (Result<String?, Error>) -> Void) { callbacks.append(completion) }
    func loadDraft(deviceId: String, sessionKey: String, scope: String, completion: (Result<Draft?, Error>) -> Void) { completion(.success(nil)) }
}
final class SettingsConversation {
    var target: (deviceID: String, agentID: String)?
    func clear() { target = nil }
}
final class Model {
    let settingsConversation = SettingsConversation()
    var context: Context? = Context()
    var isActive = true
    var selectionSupported = true
    var errorMessage: String?
    func supportsAgentSelection(on device: RemoteDesktopDevice) -> Bool { selectionSupported }
    var user: String? = "user"
    var createDraftGeneration = 0
    var createDraftDeviceId: String?
    var selectedCreateDevice: RemoteDesktopDevice? { createDraftDeviceId.map { RemoteDesktopDevice(deviceId: $0) } }
    var newTaskText = ""
    var selectedAgentIds: [String: String] = [:]
    var agentCatalogs: [String: Catalog] = [:]
    let agentStore = Store()
    let commandStore = Store()
    let devicePreferences = Preferences()
    func persistNewTaskDraft(deviceId: String) {}
    func refreshRecentSessions() {}
    func loadCachedAgents(on device: RemoteDesktopDevice, scope: String) {}
    func refreshAgents(on device: RemoteDesktopDevice) {}
    func refreshInputMetadata(on device: RemoteDesktopDevice) {}
    // PRODUCTION_METHODS
}
var checks = 0
func check(_ value: @autoclosure () -> Bool, _ label: String) {
    precondition(value(), label); checks += 1; print("PASS: \(label)")
}
let a = RemoteDesktopDevice(deviceId: "A")
let b = RemoteDesktopDevice(deviceId: "B")
do {
    let m = Model()
    m.selectCreateDevice(a)
    check(m.selectedAgentIds["A"] == nil, "fresh computer uses default Agent")
    m.selectAgent("historical-agent", on: a)
    check(m.selectedAgentIds["A"] == "historical-agent", "Agent missing from catalog can be selected for a new draft")
    check(m.agentStore.saved["A"] == "historical-agent", "explicit selection is persisted")
    m.agentStore.callbacks[0](.success("old-agent"))
    check(m.selectedAgentIds["A"] == "historical-agent", "delayed restoration cannot overwrite explicit selection")
    m.selectCreateDevice(a)
    check(m.selectedAgentIds["A"] == "historical-agent", "same computer retains selected Agent")
    m.selectedAgentIds["B"] = "previous-b"
    m.selectCreateDevice(b)
    check(m.selectedAgentIds["B"] == nil && m.agentStore.saved["B"] == "main", "switching computer resets remembered target to main")
    m.selectAgent("agent-b", on: b)
    m.selectCreateDevice(a)
    check(m.selectedAgentIds["A"] == nil, "switching back also resets to default")
    m.agentStore.callbacks[0](.success("stale-agent"))
    check(m.selectedAgentIds["A"] == nil, "old same-computer callback is rejected after round trip")
    m.selectAgent("wrong-device", on: b)
    check(m.selectedAgentIds["A"] == nil, "stale device selection cannot change current target")
}
do {
    let m = Model(); m.selectCreateDevice(a)
    m.agentStore.callbacks[0](.success("remembered"))
    check(m.selectedAgentIds["A"] == "remembered", "relaunch restores last explicitly selected Agent")
}
do {
    let m = Model(); m.selectCreateDevice(a)
    m.isActive = false; m.selectAgent("late-tap", on: a)
    check(m.selectedAgentIds.isEmpty && m.agentStore.saved.isEmpty, "inactive model rejects late Agent tap")
    m.agentStore.callbacks[0](.success("late-restore"))
    check(m.selectedAgentIds.isEmpty, "inactive model rejects delayed restoration")
    m.isActive = true; m.context = nil; m.selectAgent("logged-out", on: a)
    check(m.selectedAgentIds.isEmpty, "missing account context rejects selection")
    m.context = Context(scope: "another-owner")
    m.agentStore.callbacks[0](.success("old-account"))
    check(m.selectedAgentIds.isEmpty, "different account rejects delayed restoration")
    m.selectAgent("", on: a)
    check(m.selectedAgentIds.isEmpty, "empty Agent identity rejected")
}
do {
    let m = Model(); m.selectCreateDevice(a)
    m.agentCatalogs["A"] = Catalog(items: [Agent(agentId: "main"), Agent(agentId: "custom"), Agent(agentId: "disabled", canCreate: false)])
    check(m.selectedAgent(on: a)?.agentId == "main" && m.validateAgentSubmission(on: a), "fresh selection resolves to available main Agent")
    m.selectAgent("custom", on: a)
    check(m.selectedAgent(on: a)?.agentId == "custom" && m.validateAgentSubmission(on: a), "available custom Agent remains valid for submission")
    m.selectAgent("disabled", on: a)
    check(m.selectedAgentIds["A"] == "disabled" && !m.validateAgentSubmission(on: a), "unavailable Agent opens draft but submission stays blocked")
    m.selectAgent("historical-only", on: a)
    check(!m.validateAgentSubmission(on: a), "missing Agent metadata never falls back to main on submission")
    check(m.errorMessage?.contains("新建任务配置") == true, "ready catalog missing selected Agent explains desktop configuration sync")
    m.selectAgent("custom", on: a); m.selectionSupported = false
    check(!m.validateAgentSubmission(on: a), "unsupported custom Agent selection never submits as main")
    m.selectionSupported = true; m.agentCatalogs["A"]?.syncStatus = "syncing"
    check(!m.validateAgentSubmission(on: a), "custom Agent waits for ready catalog")
    check(m.errorMessage?.contains("尚未同步完成") == true, "pending catalog is not described as an expired Agent")
    m.selectAgent("main", on: a); m.selectionSupported = false
    check(m.validateAgentSubmission(on: a), "legacy main Agent submission remains supported")
}
print("\(checks) Agent selection regression checks passed")
