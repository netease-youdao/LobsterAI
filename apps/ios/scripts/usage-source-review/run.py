#!/usr/bin/env python3
"""Screenshot the production usage records card with isolated, non-network ledger fixtures."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='usage-source-ui-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
paths = ['Profile/UsageModels.swift', 'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift',
         'Localization/AppLanguage.swift', 'Localization/L10n.swift']
for path in paths:
    shutil.copy(repo / 'LobsterAI' / path, root)
view = (repo / 'LobsterAI/Profile/UsageView.swift').read_text()
card = view[view.index('    private var recordsCard:'):view.index('    @ViewBuilder private func issue(')]
components = view[view.index('private struct UsageCardModifier:'):view.index('private struct ActivityHeatmap:')]
footer = view[view.index('private struct UsageViewportHeightKey:'):]
source = 'import SwiftUI\nimport os.log\n' + components.replace('private extension View', 'extension View') + footer
(root / 'Production.swift').write_text(source)
detail = (repo / 'LobsterAI/Profile/UsageDetailView.swift').read_text().replace('import Toaster\n', '')
(root / 'UsageDetailView.swift').write_text(detail)
harness = Path(__file__).with_name('Harness.swift').read_text().replace('// PRODUCTION_RECORDS_CARD', card)
(root / 'Harness.swift').write_text(harness)
for name in ['UsageUITests.swift']:
    shutil.copy(Path(__file__).with_name(name), root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/UsageReview.xcodeproj")
app = p.new_target(:application, 'UsageReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'UsageUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'UsageUITests.swift' ? test : app
 target.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f)))
end
['zh-Hans.lproj','en.lproj','Assets.xcassets'].each do |name|
 app.resources_build_phase.add_file_reference(p.main_group.new_file(name))
end
[app,test].each do |t|
 t.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "local.review.#{t.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['SWIFT_VERSION'] = '5.0'
  c.build_settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = 'REMOTE_UNIT_TESTS'
  c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
  c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  c.build_settings['TEST_TARGET_NAME'] = app.name if t == test
 end
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'UsageReview', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'UI artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'UsageReview.xcodeproj'), '-scheme', 'UsageReview',
        '-destination', f'platform=iOS Simulator,id={args.device}', '-derivedDataPath', str(root / 'build'),
        '-resultBundlePath', str(root / 'results.xcresult'), '-collect-test-diagnostics', 'never',
        '-parallel-testing-enabled', 'NO', 'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
if (root / 'results.xcresult').exists():
    subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--path', str(root / 'results.xcresult'), '--output-path', str(root / 'screenshots')])
raise SystemExit(result.returncode)
