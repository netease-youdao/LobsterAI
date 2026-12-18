#!/usr/bin/env python3
"""Run the production long-image renderer, Down parser and assets in an isolated iOS test host.
Requires a Down.framework built for the chosen destination (from the workspace build) and bundle install.
Only visibility and the test resource bundle lookup change in the temporary source copy.
"""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--physical', action='store_true', help='Run on a connected physical iPhone/iPad')
parser.add_argument('--team', default='', help='Development team for physical device signing')
parser.add_argument('--hosted', action='store_true', help='Required: attach the capture surface to a foreground application host')
parser.add_argument('--down-framework-dir', type=Path, required=True)
args = parser.parse_args()
if args.physical and not args.team:
    parser.error('--physical requires --team')
if not args.hosted:
    parser.error("--hosted is required for foreground WKWebView snapshots")
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='conversation-share-regression-'))
shutil.copy(repo / 'LobsterAI/DesignSystem/LobsterHaptics.swift', root)
source = (repo / 'LobsterAI/Remote/RemoteMarkdownView.swift').read_text()
# The share document uses the Markdown renderer, independently of the reader UI.
tone = source[source.index('enum RemoteMarkdownTone:'):source.index('enum RemoteMarkdownRevealTracker')]
renderer = source[source.index('enum RemoteMarkdownRenderer {'):]
source = 'import Down\nimport SwiftUI\nimport WebKit\n' + tone + renderer
source = source.replace('Bundle.main', 'Bundle(for: HarnessMarker.self)')
(root / 'RemoteMarkdownView.swift').write_text(source)
shutil.copy(repo / 'LobsterAI/Remote/RemoteMathPlaceholderProcessor.swift', root)
shutil.copy(Path(__file__).with_name('NativeTests.swift'), root)
for name in ['ConversationShareDocument.swift', 'ConversationShareRenderer.swift']:
    shutil.copy(repo / 'LobsterAI/Remote' / name, root)
models = (repo / 'LobsterAI/Remote/ConversationShareModels.swift').read_text()
start = models.index('/// A visible question')
end = models.index('struct ConversationShareBlock')
(root / 'ConversationShareModels.swift').write_text(models[:start] + models[end:])
shutil.copytree(repo / 'LobsterAI/Resources/MarkdownAssets', root / 'MarkdownAssets')
shutil.copytree(repo / 'Pods/Down/Sources/Down/Resources/DownView.bundle', root / 'DownView.bundle')
if args.hosted:
    (root / 'Host').mkdir()
    (root / 'Host/Main.swift').write_text("""
import SwiftUI
@main struct MarkdownHost: App {
    var body: some Scene { WindowGroup { Color.white } }
}
""")
    assets = root / 'Host/Assets.xcassets'
    assets.mkdir()
    (assets / 'Contents.json').write_text('{"info":{"author":"xcode","version":1}}')
    shutil.copytree(repo / 'LobsterAI/Assets.xcassets/TablerIcons/tabler-close.imageset', assets / 'tabler-close.imageset')
(root / 'create.rb').write_text('''require 'xcodeproj'
root, framework_dir, repo, hosted, physical, team = ARGV
p = Xcodeproj::Project.new("#{root}/MarkdownReview.xcodeproj")
t = p.new_target(:unit_test_bundle, 'MarkdownReview', :ios, '15.0')
Dir.glob("#{root}/*.swift").each { |f| t.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f))) }
['MarkdownAssets', 'DownView.bundle'].each do |name|
 r = p.main_group.new_file(name); r.last_known_file_type = 'folder'; t.resources_build_phase.add_file_reference(r)
end
t.frameworks_build_phase.add_file_reference(p.main_group.new_file("#{framework_dir}/Down.framework"))
t.build_configurations.each do |c|
 c.build_settings.merge!({'PRODUCT_BUNDLE_IDENTIFIER'=>'local.review.markdown', 'GENERATE_INFOPLIST_FILE'=>'YES',
 'SWIFT_VERSION'=>'5.0', 'CODE_SIGNING_ALLOWED'=>'NO', 'ARCHS'=>'arm64',
 'HEADER_SEARCH_PATHS'=>["#{repo}/Pods/Down/Sources/cmark"],
 'SWIFT_INCLUDE_PATHS'=>["#{repo}/Pods/Down/Sources/cmark/include"],
 'FRAMEWORK_SEARCH_PATHS'=>[framework_dir], 'TARGETED_DEVICE_FAMILY'=>'1,2'})
end
if hosted == 'true'
 host = p.new_target(:application, 'MarkdownHost', :ios, '15.0')
 host.source_build_phase.add_file_reference(p.main_group.new_file('Host/Main.swift'))
 host.resources_build_phase.add_file_reference(p.main_group.new_file('Host/Assets.xcassets'))
 embed = host.new_copy_files_build_phase('Embed Frameworks')
 embed.dst_subfolder_spec = '10'
 embed.add_file_reference(p.main_group.new_file("#{framework_dir}/Down.framework"))
 host.build_configurations.each do |c|
  c.build_settings.merge!({'PRODUCT_BUNDLE_IDENTIFIER'=>'local.review.markdown.host',
   'GENERATE_INFOPLIST_FILE'=>'YES', 'INFOPLIST_KEY_UILaunchScreen_Generation'=>'YES',
   'ASSETCATALOG_COMPILER_APPICON_NAME'=>'',
   'SWIFT_VERSION'=>'5.0', 'CODE_SIGNING_ALLOWED'=>'NO', 'ARCHS'=>'arm64', 'TARGETED_DEVICE_FAMILY'=>'1,2'})
 end
 t.add_dependency(host)
 t.build_configurations.each do |c|
  c.build_settings['TEST_HOST'] = '$(BUILT_PRODUCTS_DIR)/MarkdownHost.app/MarkdownHost'
  c.build_settings['BUNDLE_LOADER'] = '$(TEST_HOST)'
 end
end
if physical == 'true'
 p.targets.each do |target|
  target.build_configurations.each do |c|
   c.build_settings['CODE_SIGNING_ALLOWED'] = 'YES'
   c.build_settings['CODE_SIGN_STYLE'] = 'Automatic'
   c.build_settings['DEVELOPMENT_TEAM'] = team
   c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.youdao.lobsterai.sharetest.' + target.name.downcase
  end
 end
 host.copy_files_build_phases.each { |phase| phase.remove_from_project }
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(t); scheme.add_test_target(t); scheme.save_as(p.path, 'MarkdownReview', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root/'create.rb'), str(root), str(args.down_framework_dir.resolve()), str(repo), str(args.hosted).lower(), str(args.physical).lower(), args.team], cwd=repo, check=True)
print(f'Native regression artifacts: {root}', flush=True)
with (root/'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root/'MarkdownReview.xcodeproj'), '-scheme', 'MarkdownReview',
        '-destination', f'platform={"iOS" if args.physical else "iOS Simulator"},id={args.device}', '-derivedDataPath', str(root/'build'),
        '-parallel-testing-enabled', 'NO',
        *(['-allowProvisioningUpdates'] if args.physical else []),

        'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root/'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error:' in line:
        print(line)
raise SystemExit(result.returncode)
