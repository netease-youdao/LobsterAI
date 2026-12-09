#!/usr/bin/env python3
"""Exercise production deletion state transitions without a live account or backend."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
vm = (repo / 'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
def section(source, start, end):
    return source[source.index(start):source.index(end, source.index(start))]

production = section(vm, '    func isDeletionLoading(', '    func canDelete(')
production += section(vm, '    private func handleDeletionActionResult(', '    private func restoreSessionDeletions(')
production += section(vm, '    private func handleDeletedSession(', '    private func handleRevokedAccess(')
production += section(vm, '    private func invalidateDrawerAgentRequests(', '    /// History carries Agent identities')
production = production.replace('private func ', 'func ')
state = section(vm, '    struct DeletionActionPrompt:', '    @Published private(set) var completedUnreadSessionIDs')
model = section(models, 'struct RemoteSessionDeletionRequest:', 'struct RemoteSessionDeletionPage:')
model += section(models, 'struct RemotePendingSessionDeletion:', '\n}', ) + '\n}\n'
model += section(models, 'struct RemoteSessionDeletionGuard:', 'enum RemoteSessionDeletionAccess:')
source = Path(__file__).with_name('Harness.swift').read_text().replace('// PRODUCTION_MODELS', model).replace('// PRODUCTION_STATE', state).replace('// PRODUCTION_METHODS', production)
with tempfile.TemporaryDirectory(prefix='lobster-deletion-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(source)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'), str(root / 'main.swift'), '-o', str(root / 'regression')], check=True)
    subprocess.run([str(root / 'regression')], check=True)
