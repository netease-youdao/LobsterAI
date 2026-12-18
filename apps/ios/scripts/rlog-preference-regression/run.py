#!/usr/bin/env python3
"""Exercise the production privacy UI and rlog runtime with all HTTP intercepted locally."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--physical', action='store_true', help='Run the isolated offline harness on a physical device')
parser.add_argument('--team', default='', help='Signing team required with --physical')
parser.add_argument('--only-testing', action='append', help='PrivacyUITests method name; repeatable')
args = parser.parse_args()
if args.physical and not args.team:
    parser.error('--physical requires --team')
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='rlog-preference-review-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
for path in ['Analytics/AppAnalytics.swift', 'Analytics/RLogEvent.swift', 'Analytics/RLogReporter.swift',
             'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    shutil.copy(repo / 'LobsterAI' / path, root)
# Sole production transport substitution: intercept every session, including identity reads.
# The runtime, persistence, event gate and reporter remain production implementations.
transport = root / 'RLogReporter.swift'
source = transport.read_text()
assert source.count('let config = URLSessionConfiguration.ephemeral') == 1
transport.write_text(source.replace('let config = URLSessionConfiguration.ephemeral',
    'let config = URLSessionConfiguration.ephemeral\n        config.protocolClasses = [FixtureHTTP.self]'))
profile = (repo / 'LobsterAI/Profile/ProfileView.swift').read_text()
privacy = profile[profile.index('    private var privacyContent:'):profile.index('    private var languageContent:')]
privacy += profile[profile.index('    private func profileCard<'):profile.index('    private var profilePlanName:')]
privacy += profile[profile.index('    private func monochromeSymbolIcon('):profile.index('    private func menuRow(')]
drawer = (repo / 'LobsterAI/App/AppDrawerShell.swift').read_text()
style = drawer[drawer.index('struct HomeRecentTaskButtonStyle:'):drawer.index('/// Deep conversation surfaces')]
harness = Path(__file__).with_name('Harness.swift').read_text() + '\n' + style
(root / 'Harness.swift').write_text(harness.replace('// PRODUCTION_PRIVACY_CONTENT', privacy))
shutil.copy(Path(__file__).with_name('PrivacyUITests.swift'), root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
(root / 'Info.plist').write_bytes(plistlib.dumps({'LobsterAnalyticsEnabled': True, 'LobsterAnalyticsChannel': 'unknown'}))
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/PrivacyReview.xcodeproj")
app = p.new_target(:application, 'PrivacyReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'PrivacyUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'PrivacyUITests.swift' ? test : app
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
  c.build_settings['INFOPLIST_FILE'] = 'Info.plist' if t == app
  c.build_settings['TEST_TARGET_NAME'] = app.name if t == test
 end
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'PrivacyReview', true)
''')
env = dict(os.environ, GEM_HOME=str(repo / 'vendor/bundle/ruby/2.6.0'), GEM_PATH=str(repo / 'vendor/bundle/ruby/2.6.0'))
if args.physical:
    create = root / 'create.rb'
    code = create.read_text().replace('local.review.#{t.name}', 'com.youdao.lobsterai.review.#{t.name}')
    code = code.replace("c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'",
        "c.build_settings['CODE_SIGN_STYLE'] = 'Automatic'\n  c.build_settings['DEVELOPMENT_TEAM'] = ENV.fetch('REVIEW_SIGNING_TEAM')")
    create.write_text(code)
    env['REVIEW_SIGNING_TEAM'] = args.team
subprocess.run(['ruby', str(root / 'create.rb'), str(root)], env=env, check=True)
print(f'UI/runtime test artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'PrivacyReview.xcodeproj'), '-scheme', 'PrivacyReview',
        '-destination', f'platform={"iOS" if args.physical else "iOS Simulator"},id={args.device}', '-derivedDataPath', str(root / 'build'),
        '-resultBundlePath', str(root / 'results.xcresult'), '-parallel-testing-enabled', 'NO',
        '-collect-test-diagnostics', 'never'] +
        ['-only-testing:PrivacyUITests/PrivacyUITests/' + name for name in (args.only_testing or [])] +
        ['test'], stdout=log, stderr=subprocess.STDOUT)
print((root / 'test.log').read_text()[-6000:])
raise SystemExit(result.returncode)
