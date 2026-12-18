#!/usr/bin/env python3
"""Exercise production targeted catalog routing without a signed app or account."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
source = (repo / 'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
start = source.index('    private func refreshChangedSessionCatalogs(')
end = source.index('    private func refreshSessionCatalogIfNeeded(', start)
method = source[start:end].replace('private func ', 'func ')
models = (repo / 'LobsterAI/Remote/RemoteRealtimeModels.swift').read_text()
models = models[models.index('struct RemoteCatalogChange:'):models.index('enum RemoteInboundFrame:')]
harness = r'''
import Foundation
struct Agent { let agentId: String }
struct RemoteSessionSummary { let sessionId: String; let deviceId: String; let agent: Agent? }
struct Device { let deviceId: String }
struct Detail { let session: RemoteSessionSummary }
struct Deferred { let sessions: [RemoteSessionSummary] }
// MODELS
final class Model {
    var sessions: [RemoteSessionSummary] = []
    var recentSessions: [RemoteSessionSummary] = []
    var deferredCatalog: Deferred?
    var drawerAgentSessions: [String: [RemoteSessionSummary]] = [:]
    var detail: Detail?
    var selectedDeviceId: String?
    var selectedAgentFilterId: String?
    var selectedCreateDevice: Device? = Device(deviceId: "A")
    var loadingDrawerAgentIDs = Set<String>()
    var history = 0, recent = 0, allGroups = 0
    var groups: [String] = [], queued: [RemoteCatalogRefreshPlan] = []
    var timers: [() -> Void] = []
    lazy var catalogRefreshCoalescer = RemoteCatalogRefreshCoalescer(
        schedule: { [weak self] in self?.timers.append($0) },
        deliver: { [weak self] in self?.queued.append($0) })
    func refreshSessionCatalogIfNeeded() { history += 1 }
    func refreshRecentSessions(refreshAgentGroups: Bool = true) {
        recent += 1
        if refreshAgentGroups { allGroups += 1 }
    }
    func refreshDrawerAgentSessions() { allGroups += 1 }
    func fetchDrawerAgentSessions(_ id: String, replacing: Bool) {
        precondition(replacing); groups.append(id)
    }
    // METHOD
}
var checks = 0
func check(_ value: @autoclosure () -> Bool, _ label: String) {
    precondition(value(), label); checks += 1; print("PASS: \(label)")
}
func item(_ id: String, _ agent: String = "main", _ device: String = "A") -> RemoteSessionSummary {
    .init(sessionId: id, deviceId: device, agent: Agent(agentId: agent))
}
do {
    let m = Model(); m.sessions = [item("one"), item("two", "custom")]
    m.refreshChangedSessionCatalogs(["A": ["one"]])
    check(m.groups == ["main"] && m.allGroups == 0, "one changed session refreshes only its Agent")
    check(m.history == 1 && m.recent == 1, "shared lists retain authoritative ordering updates")
    m.refreshChangedSessionCatalogs(["A": ["one", "two"]])
    check(m.groups == ["main", "custom", "main"], "parallel Agents each refresh once")
}
do {
    let m = Model(); m.sessions = [item("other", "main", "B")]
    m.selectedDeviceId = "A"
    m.refreshChangedSessionCatalogs(["B": ["other"]])
    check(m.history == 0 && m.recent == 0 && m.allGroups == 0, "other computer cannot refresh selected computer lists")
}
do {
    let m = Model(); m.sessions = [item("one")]
    m.selectedDeviceId = "A"; m.selectedAgentFilterId = "custom"
    m.refreshChangedSessionCatalogs(["A": ["one"]])
    check(m.history == 0 && m.groups == ["main"], "unaffected history Agent filter is skipped")
    m.refreshChangedSessionCatalogs(["A": ["new"]])
    check(m.history == 1 && m.allGroups == 1, "unseen task retains fallback reconciliation")
}
do {
    let m = Model(); m.detail = Detail(session: item("one", "custom"))
    m.loadingDrawerAgentIDs = ["custom"]
    m.refreshChangedSessionCatalogs(["A": ["one"]])
    check(m.groups.isEmpty && m.timers.count == 1, "in-flight pagination is preserved and change is queued")
    m.timers.removeFirst()()
    check(m.queued.first?.sessionIdsByDevice == ["A": ["one"]], "in-flight change is not lost")
}
do {
    let m = Model(); m.drawerAgentSessions = ["custom": [item("page-two", "custom")]]
    m.refreshChangedSessionCatalogs(["A": ["page-two"]])
    check(m.groups == ["custom"] && m.allGroups == 0, "loaded later pages can resolve Agent identity")
}
print("\(checks) catalog routing regression checks passed")
'''
with tempfile.TemporaryDirectory(prefix='catalog-routing-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(harness.replace('// MODELS', models).replace('// METHOD', method))
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(root / 'main.swift'), '-o', str(root / 'tests')], check=True)
    subprocess.run([str(root / 'tests')], check=True)
