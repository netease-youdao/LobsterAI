#!/usr/bin/env python3
"""Exercise production Agent drawer pagination with controllable callbacks."""
from pathlib import Path
import subprocess
import tempfile
repo = Path(__file__).resolve().parents[2]
vm = (repo / 'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
start = vm.index('    private func invalidateDrawerAgentRequests(')
end = vm.index('    private func logRecentDiagnostic(', start)
methods = vm[start:end].replace('private func ', 'func ')
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
filters = models[models.index('struct RemoteHistoryAgentFilters {'):models.index('enum RemoteDecimalString {')]
harness = Path(__file__).with_name('Harness.swift').read_text().replace('// PRODUCTION_FILTERS', filters)
with tempfile.TemporaryDirectory(prefix='agent-groups-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(harness.replace('// PRODUCTION_METHODS', methods))
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'), str(root / 'main.swift'), '-o', str(root / 'tests')], check=True)
    subprocess.run([str(root / 'tests')], check=True)
