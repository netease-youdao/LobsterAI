#!/usr/bin/env python3
"""Run the production history-loading methods with controllable network/disk callbacks.

No live account or backend is used. Model/SQLite behavior is covered by LobsterAITests;
this harness exercises the ViewModel wiring excluded from that lightweight target.
"""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
vm = (repo / 'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
view = (repo / 'LobsterAI/Remote/ConversationTranscript.swift').read_text()
def section(source, start, end):
    return source[source.index(start):source.index(end, source.index(start))]

production = section(vm, '    @discardableResult\n    func loadEarlierMessages()', '    func loadMessageReference(')
production += section(vm, '    private func resumeConversationHistoryIfNeeded()', '    /// Keeps diagnostics')
production += section(vm, '    private func drainEvents()', '    private func commitEvent(')
production += section(vm, '    private func refreshAfterNetworkRecovery(', '    private func restoreActiveSubscription()')
production += section(vm, '    private func persistAndPublish(', '    private func auditArtifactBlocks(')
production = production.replace('private func ', 'func ')
state = section(models, 'struct RemoteHistoryPageGate {', 'struct RemoteReplyContentRequestGate {')
viewport = section(view, '    private func beginHistoryLoad()', '    private func locateInitialEntry(')
viewport += section(view, '    private func returnToLatest()', '    private func scheduleBottomLayout()')
viewport = viewport.replace('private func ', 'func ')
harness = Path(__file__).with_name('Harness.swift').read_text()
harness = harness.replace('// PRODUCTION_VIEWPORT', viewport)
with tempfile.TemporaryDirectory(prefix='lobster-history-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(harness.replace('// PRODUCTION_STATE', state).replace('// PRODUCTION_METHODS', production))
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(root / 'main.swift'), '-o', str(root / 'regression')], check=True)
    subprocess.run([str(root / 'regression')], check=True)
