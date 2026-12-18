#!/usr/bin/env python3
"""Exercise the production search UI with deterministic local data and failures."""
import argparse
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from analytics_regression_support import prepare_core
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='task-search-regression-'))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
prepare_core(repo, root)
for file in ['Remote/RemoteTaskSearchView.swift', 'DesignSystem/LobsterTheme.swift',
             'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    source = repo / 'LobsterAI' / file
    text = source.read_text()
    if source.name == 'AppAppearanceStore.swift':
        text = ''.join(line for line in text.splitlines(True) if 'AppAnalytics.record' not in line)
    (root / source.name).write_text(text)
for folder in ['Assets.xcassets', 'zh-Hans.lproj', 'en.lproj']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
for file in ['Harness.swift', 'SearchUITests.swift', 'create.rb']:
    shutil.copy(Path(__file__).with_name(file), root)
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'Artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'Search.xcodeproj'),
        '-scheme', 'Search', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), '-resultBundlePath', str(root / 'results.xcresult'),
        'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'error:' in line or '** TEST ' in line:
        print(line)
raise SystemExit(result.returncode)
