#!/usr/bin/env python3
"""Compile and exercise production avatar identifier/palette resolution."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
source = (repo / 'LobsterAI/DesignSystem/LobsterIcon.swift').read_text()
source = source[source.index('struct AgentAvatarIcon: View {'):]
source = source[:source.index('    var body: some View {')] + '}\n'
source = source.replace('struct AgentAvatarIcon: View {', 'struct AgentAvatarIcon {')
source = source.replace('        var background: Color { Color(dynamicLight: light, dark: dark) }', '')
source = (repo / 'LobsterAI/Remote/ExpertAvatarCatalog.swift').read_text() + '\n' + source
assets = sorted(p.name.removeprefix('agent-avatar-').removesuffix('.imageset')
                for p in (repo / 'LobsterAI/Assets.xcassets/AgentAvatars').glob('*.imageset'))
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
source += models[models.index('enum RemoteDecimalString {'):models.index('struct RemoteSessionRun:')]
source += models[models.index('struct RemoteAgentSummary:'):models.index('struct RemoteInputModel:')]
source += models[models.index('extension RemoteAgentSummary {'):models.index('extension RemoteMessage {')]
checks = '''
let names = ASSETS
precondition(names.count == 30)
precondition(Set(names) == Set(AgentAvatarIcon.palettes.keys))
for name in names {
    let old = "agent-avatar-svg_" + name
    let wire = "agent-avatar-svg:" + name
    for icon in [old, wire, " \\n" + wire + "\\t"] {
        precondition(AgentAvatarIcon.assetName(for: icon) == "agent-avatar-" + name)
        let palette = AgentAvatarIcon.palette(for: icon)
        precondition(palette.light == AgentAvatarIcon.palette(for: old).light)
        precondition(palette.dark == AgentAvatarIcon.palette(for: old).dark)
    }
}
precondition(AgentAvatarIcon.cloudIcon(avatarKey: " code ", expertID: "dsh-general") == "agent-avatar-svg:code")
for missing in [nil, "", "unknown"] as [String?] {
    precondition(AgentAvatarIcon.cloudIcon(avatarKey: missing, expertID: "dsh-general") == "agent-avatar-svg:document")
    precondition(AgentAvatarIcon.cloudIcon(avatarKey: missing, expertID: "books") == "agent-avatar-svg:books")
    precondition(AgentAvatarIcon.cloudIcon(avatarKey: missing, expertID: "new-expert") == "agent-avatar-svg:lobster")
}
let lobsterPalette = AgentAvatarIcon.palette(for: "agent-avatar-svg:lobster")
precondition(lobsterPalette.light == 0xF7B29C && lobsterPalette.dark == 0x8C371D)
precondition(AgentAvatarIcon.mainAgentPalette.light == 0xFF785A)
precondition(AgentAvatarIcon.mainAgentPalette.dark == 0xDF3F20)
let invalid: [String?] = [nil, "", " \\n\\t", "code", "agent-avatar-svg_", "agent-avatar-svg:",
    "agent-avatar-svg_unknown", "agent-avatar-svg:unknown", "agent-avatar-svg_code:extra",
    "agent-avatar-svg:code_extra", "agent-avatar-svg__code", "agent-avatar-svg_CODE",
    "https://example.com/icon.svg", "agent-avatar-svg_../code", "agent-avatar-svg_<svg/>"]
for icon in invalid {
    precondition(AgentAvatarIcon.assetName(for: icon) == "agent-avatar-lobster")
    precondition(AgentAvatarIcon.palette(for: icon).light == lobsterPalette.light)
    precondition(AgentAvatarIcon.palette(for: icon).dark == lobsterPalette.dark)
}
for emoji in ["📋", "🤖", "👩🏽‍💻", "🇨🇳", "1️⃣", "❤️"] {
    precondition(AgentAvatarIcon.emoji(for: emoji) == emoji)
    for icon in [emoji, " " + emoji + " "] {
        precondition(AgentAvatarIcon.palette(for: icon).light == 0xE9E7F0)
        precondition(AgentAvatarIcon.palette(for: icon).dark == 0x393644)
    }
}
for text in ["1", "#", "abc", "📋hello", "🤖📋", "<svg/>", "https://example.com", "agent-avatar-svg:code"] {
    precondition(AgentAvatarIcon.emoji(for: text) == nil)
}
func summary(_ version: String, _ icon: String?, id: String = "agent") -> RemoteAgentSummary {
    RemoteAgentSummary(agentId: id, name: "Agent", icon: icon, kind: "owned", version: version, state: "active")
}
func catalog(_ version: String, _ icon: String?) -> RemoteAgentCatalogItem {
    RemoteAgentCatalogItem(agentId: "agent", name: "Agent", icon: icon, kind: "owned", version: version,
        enabled: true, defaultWorkspaceId: "w", workspaceAvailable: true, unavailableReason: nil,
        defaultModelLabel: nil, defaultInput: nil)
}
func resolve(_ item: RemoteAgentCatalogItem?, _ summaries: [RemoteAgentSummary]) -> String? {
    RemoteAgentSummary.displayIcon(agentId: "agent", catalog: item, summaries: summaries)
}
precondition(resolve(catalog("9", "old"), [summary("10", "new")]) == "new")
precondition(resolve(catalog("10", "new"), [summary("9", "old")]) == "new")
precondition(resolve(catalog("10", nil), [summary("9", "old"), summary("10", "old")]) == nil)
precondition(resolve(catalog("9", "old"), [summary("10", nil)]) == nil)
precondition(resolve(nil, [summary("8", "old"), summary("10", "new"), summary("9", "older")]) == "new")
precondition(resolve(nil, [summary("99", "wrong", id: "other")]) == nil)
precondition(resolve(catalog("10", "current"), [summary("99", "wrong", id: "other")]) == "current")
precondition(resolve(nil, []) == nil)
precondition(resolve(catalog("99999999999999999999", "old"), [summary("100000000000000000000", "new")]) == "new")
print("PASS: 30 icons, legacy identifiers, palettes, emoji safety, null clearing, version ordering and Agent identity")
'''.replace('ASSETS', '[' + ', '.join('"' + name + '"' for name in assets) + ']')
with tempfile.TemporaryDirectory(prefix='agent-avatar-regression-') as temp:
    root = Path(temp)
    path = root / 'main.swift'
    path.write_text('import Foundation\n' + source + checks)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'), str(path), '-o', str(root / 'tests')], check=True)
    subprocess.run([str(root / 'tests')], check=True)
