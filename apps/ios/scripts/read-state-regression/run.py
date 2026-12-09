#!/usr/bin/env python3
"""Verify unread dots using the production drawer, history row and theme; no account/network side effects."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='read-state-regression-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
for path in ['Analytics/RLogEvent.swift', 'App/AppDrawerShell.swift', 'Remote/RemoteSessionListMenu.swift', 'App/AppNavigationState.swift', 'Home/HomeModels.swift',
             'DesignSystem/LobsterHaptics.swift', 'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    shutil.copy(repo / 'LobsterAI' / path, root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
(root / 'RemoteSessionStatusPresentation.swift').write_text('import Foundation\n' + models[models.index('struct RemoteSessionStatusPresentation:'):models.index('struct RemoteSessionDeletionGuard:')])
(root / 'RemoteRecentSessionPolicy.swift').write_text('import Foundation\n' + models[models.index('enum RemoteRecentSessionPolicy {'):models.index('enum RemoteSessionCatalogPublicationPolicy {')])
home = (repo / 'LobsterAI/Home/HomeView.swift').read_text()
(root / 'HomeDeviceButton.swift').write_text('import SwiftUI\n' + home[home.index('struct HomeDeviceButton: View {'):])
views = (repo / 'LobsterAI/Remote/RemoteSessionsView.swift').read_text()
(root / 'RemoteSessionRow.swift').write_text('import SwiftUI\n' + views[views.index('private struct RemoteSessionRow: View {'):views.index('private struct RemoteSessionActionMenu: View {')].replace('private struct RemoteSessionRow:', 'struct RemoteSessionRow:'))
shutil.copy(Path(__file__).with_name('ReadStateUITests.swift'), root)
shutil.copy(Path(__file__).with_name('Harness.swift'), root)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/ReadStateReview.xcodeproj")
app = p.new_target(:application, 'ReadStateReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'ReadStateUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'ReadStateUITests.swift' ? test : app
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
  c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
  c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  c.build_settings['INFOPLIST_KEY_UISupportedInterfaceOrientations'] = 'UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight'
  c.build_settings['TEST_TARGET_NAME'] = app.name if t == test
 end
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'ReadStateReview', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'UI test artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'ReadStateReview.xcodeproj'),
        '-scheme', 'ReadStateReview', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), '-resultBundlePath', str(root / 'results.xcresult'),
        '-collect-test-diagnostics', 'never', 'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--path', str(root / 'results.xcresult'),
                '--output-path', str(root / 'screenshots')])
raise SystemExit(result.returncode)
