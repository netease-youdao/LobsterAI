#!/usr/bin/env python3
"""Render production avatar components with an intercepted, deterministic expert CDN."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='expert-avatar-review-'))
source = (repo/'LobsterAI/DesignSystem/LobsterIcon.swift').read_text()
source = 'import SwiftUI\n' + source[source.index('struct AgentAvatarIcon: View'):]
theme = (repo/'LobsterAI/DesignSystem/LobsterTheme.swift').read_text()
source += theme[theme.index('extension Color {'):theme.index('/// Informational state')]
(root/'Production.swift').write_text(source)
for name in ['ExpertAvatarCatalog.swift', 'ExpertAvatarHTTPClient.swift', 'ExpertAvatarStore.swift', 'ExpertAvatarView.swift']:
    shutil.copy(repo/'LobsterAI/Remote'/name, root)
shutil.copy(repo/'LobsterAI/App/AppConfiguration.swift', root)
shutil.copytree(repo/'LobsterAI/Assets.xcassets', root/'Assets.xcassets')
for name in ['Harness.swift', 'UITests.swift', 'ContentWriter.webp']:
    shutil.copy(Path(__file__).with_name(name), root)
(root/'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/AvatarReview.xcodeproj")
app = p.new_target(:application, 'AvatarReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'AvatarUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'UITests.swift' ? test : app
 target.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f)))
end
['Assets.xcassets', 'ContentWriter.webp'].each { |f| app.resources_build_phase.add_file_reference(p.main_group.new_file(f)) }
[app,test].each do |t|
 t.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "local.review.#{t.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['SWIFT_VERSION'] = '5.0'
  c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
  c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  c.build_settings['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
  c.build_settings['TEST_TARGET_NAME'] = app.name if t == test
 end
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'AvatarReview', true)
''')
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(root, flush=True)
with (root/'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild','-project',str(root/'AvatarReview.xcodeproj'),'-scheme','AvatarReview',
        '-destination',f'platform=iOS Simulator,id={args.device}','-derivedDataPath',str(root/'build'),
        '-resultBundlePath',str(root/'results.xcresult'),'-collect-test-diagnostics','never','test'],stdout=log,stderr=subprocess.STDOUT)
for line in (root/'test.log').read_text().splitlines():
    if 'error:' in line or 'Test Case ' in line or '** TEST ' in line: print(line)
raise SystemExit(result.returncode)
