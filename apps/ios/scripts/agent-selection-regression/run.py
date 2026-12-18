#!/usr/bin/env python3
"""Exercise production draft Agent selection and delayed restoration callbacks."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
source = (repo / 'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
selection = source[source.index('    func selectAgent('):source.index('    func refreshAgents(')]
switching = source[source.index('    func selectCreateDevice(_'):source.index('    func cancelCurrentRun()')]
resolved = source[source.index('    func selectedAgent(on'):source.index('    func selectedDefaultModelLabel(')]
gate_start = source.index('        let selectionEnabled = supportsAgentSelection(on: device)')
gate_end = source.index('        if usesInputV2(on: device, purpose: .createSession)', gate_start)
gate = '    func validateAgentSubmission(on device: RemoteDesktopDevice) -> Bool {\n' + source[gate_start:gate_end] + '\nreturn true\n}\n'
harness = Path(__file__).with_name('Harness.swift').read_text()
with tempfile.TemporaryDirectory(prefix='agent-selection-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(harness.replace('// PRODUCTION_METHODS', selection + switching + resolved + gate))
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'), str(root / 'main.swift'), '-o', str(root / 'tests')], check=True)
    subprocess.run([str(root / 'tests')], check=True)
