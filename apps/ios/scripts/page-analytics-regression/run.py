#!/usr/bin/env python3
"""Compare production settings/storage behavior with rlog off, on and failing."""
from pathlib import Path
import subprocess, tempfile, sys
repo = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(repo/'scripts'))
from analytics_regression_support import prepare_core
root = Path(tempfile.mkdtemp(prefix='page-analytics-tests-'))
prepare_core(repo, root)
(root/'Settings.swift').write_text((repo/'LobsterAI/Remote/RemoteAgentSettings.swift').read_text())
s = (repo/'LobsterAI/Profile/StorageSpaceView.swift').read_text().split('struct StorageSpaceView: View')[0]
s = s.replace('import SwiftUI', 'import Foundation\nimport Combine').replace('private enum StorageAction', 'enum StorageAction').replace('private final class StorageSpaceModel', 'final class StorageSpaceModel')
(root/'Storage.swift').write_text(s)
(root/'Tests.swift').write_text(Path(__file__).with_name('Tests.swift').read_text())
subprocess.run(['swiftc', '-module-cache-path', str(root/'cache')] + [str(p) for p in root.glob('*.swift')] + ['-o', str(root/'tests')], check=True)
for mode in ['off', 'on', 'failure', 'storage-failure']:
    print('Analytics mode:', mode, flush=True)
    subprocess.run([str(root/'tests'), mode], check=True)
