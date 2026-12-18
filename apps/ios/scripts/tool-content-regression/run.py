#!/usr/bin/env python3
"""Check production tool formatting without a simulator, account, or backend."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
views = (repo / 'LobsterAI/Remote/RemoteSessionsView.swift').read_text()
formatter = views[views.index('enum RemoteToolContentFormatter {'):
                  views.index('private struct RemoteZoomableImageView:')]
harness = Path(__file__).with_name('Harness.swift').read_text()
with tempfile.TemporaryDirectory(prefix='lobster-tool-content-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text('import Foundation\n' + formatter + harness)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(root / 'main.swift'), '-o', str(root / 'regression')], check=True)
    subprocess.run([str(root / 'regression')], check=True)
