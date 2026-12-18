#!/usr/bin/env python3
"""Exercise production activity rows without login SDKs or network requests.

The SwiftUI rows, formatter, labels and theme are extracted/copied unchanged.
Only the remote service, Markdown renderer and unrelated cards are stubbed.
"""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--only', action='append', default=[])
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='activity-display-regression-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
views = (repo / 'LobsterAI/Remote/RemoteSessionsView.swift').read_text()
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()

def section(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]

source = 'import SwiftUI\nimport Combine\nimport UIKit\n'
bridge = (repo / 'LobsterAI/Remote/RemoteConversationListBridge.swift').read_text()
source += section(bridge, 'private struct RemoteProcessExpansionChangedKey:', '/// UIKit scroll ownership')
for start, end in [
    ('private enum RemoteNoticeTitleAlignment:', 'private struct RemoteConversationNotice:'),
    ('private struct RemoteIconText:', 'struct RemoteLoadingView:'),
    ('private struct RemoteReplyErrorCard:', 'private struct RemoteReplyBlockView:'),
    ('private struct RemoteReplyBlockView:', 'private struct RemoteQuestionCard:'),
    ('private struct RemoteResponseProcessView<', '/// Plan exhaustion'),
    ('enum RemoteToolContentFormatter {', 'private struct RemoteZoomableImageView:'),
    ('enum RemoteSessionLabels {', 'private struct RemoteIconText:'),
]:
    source += section(views, start, end).replace('private struct ', 'struct ').replace('private enum ', 'enum ')
source += section(models, 'struct RemoteContentDisplay:', 'struct ConversationPreparedArtifactExport:')
source += section(models, 'struct RemoteArtifact:', 'struct RemoteArtifactPage:')
source += section(models, 'enum ConversationArtifactIconStyle:', 'enum ConversationArtifactPartitioner')
source += section(models, 'struct RemoteToolState:', 'enum RemoteDetailSynchronizationState')
source += section(models, 'struct RemoteResponseBlock:', 'enum RemoteActivityPresentation {')
avatar = (repo / 'LobsterAI/Remote/RemoteAgentActivityAvatar.swift').read_text()
source += section(avatar, 'enum RemoteAgentActivityPhase:', 'struct RemoteAgentActivitySnapshot:')
source += 'enum RemoteActivityPresentation {\n    static let syncWarningDelay: TimeInterval = 90\n'
source += section(models, '    enum TurnDurationFormat:', '    static func latestUserMessage(')
source += section(models, '    static func interruptionMessage(', '    static func showsStreamingIndicator(')
source += section(models, '    static func summary(', '    static func header(')
source += section(models, '    static func isToolActive(', '    private static func isTerminal(')
source += '}\n'
fixtures = (repo / 'LobsterAITests/RemoteSessionModelsTests.swift').read_text()
source += section(fixtures, 'enum RemoteWeatherProjectionFixture {', '"""#') + '"""#\n}\n'
appearance = (repo / 'LobsterAI/App/AppAppearanceStore.swift').read_text()
source += appearance[appearance.index('enum LobsterTypography {'):]
(root / 'Production.swift').write_text(source)
for relative in ['DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift',
                 'DesignSystem/LobsterHaptics.swift', 'Localization/L10n.swift', 'Localization/AppLanguage.swift']:
    shutil.copy(repo / 'LobsterAI' / relative, root)
shutil.copy(repo / 'LobsterAI/Remote/RemoteActiveProcessIndicator.swift', root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
for name in ['Harness.swift', 'ActivityDisplayUITests.swift']:
    shutil.copy(Path(__file__).with_name(name), root)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/ActivityDisplay.xcodeproj")
app = p.new_target(:application, 'ActivityDisplay', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'ActivityDisplayUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'ActivityDisplayUITests.swift' ? test : app
 target.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f)))
end
['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets'].each do |f|
 app.resources_build_phase.add_file_reference(p.main_group.new_file(f))
end
[app,test].each do |t|
 t.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "local.review.#{t.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['SWIFT_VERSION'] = '5.0'
  c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
  c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  c.build_settings['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
  c.build_settings['INFOPLIST_KEY_UISupportedInterfaceOrientations'] = 'UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight'
  c.build_settings['TEST_TARGET_NAME'] = app.name if t == test
 end
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'ActivityDisplay', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'UI test artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'ActivityDisplay.xcodeproj'),
        '-scheme', 'ActivityDisplay', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), '-resultBundlePath', str(root / 'results.xcresult'),
        '-collect-test-diagnostics', 'never', 'test'] + [f'-only-testing:ActivityDisplayUITests/ActivityDisplayUITests/{name}' for name in args.only], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
if (root / 'results.xcresult').exists():
    subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--path', str(root / 'results.xcresult'),
                    '--output-path', str(root / 'screenshots')])
raise SystemExit(result.returncode)
