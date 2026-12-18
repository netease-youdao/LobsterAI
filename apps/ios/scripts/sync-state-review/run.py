#!/usr/bin/env python3
"""Run full production conversation UI with local fixtures; never connects a real account.
Only Down/Toaster (unused in these empty-message cases) and launch data are substituted.
All injected code lives in the temporary copy, not in the shipping app.
"""
import argparse, shutil, subprocess, tempfile
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--device',required=True)
p.add_argument('--only', action='append', default=[], help='Run a named UI test method (repeatable)')
args=p.parse_args()
repo=Path(__file__).resolve().parents[2]; root=Path(tempfile.mkdtemp(prefix='sync-state-review-'))
shutil.copytree(repo/'LobsterAI',root/'LobsterAI')
for f in (root/'LobsterAI').rglob('*.swift'):
 s=f.read_text().replace('import Down\n','').replace('import Toaster\n','')
 if f.name=='AppDelegate.swift':s=s.replace('InstallationConsentRootView(languageStore: languageStore)','SyncReviewRoot()')
 if f.name=='RemoteSessionsView.swift':
  s=s.replace('private struct RemoteSessionRow: View', 'struct RemoteSessionRow: View')
  # Accelerate elapsed time only; exercise the production warning threshold and UI.
  s=s.replace('max(0, activityNow - activityProgressAt)', '(ProcessInfo.processInfo.arguments.contains("--stalled") ? 95 : max(0, activityNow - activityProgressAt))')
 if f.name=='RemoteConversationListBridge.swift':
  # Emulate native List horizontal-bounce bookkeeping without changing its vertical layout.
  s=s.replace('list.alwaysBounceVertical = true', 'list.alwaysBounceVertical = true\n            if ProcessInfo.processInfo.arguments.contains("--drawer-list-bounce") { list.alwaysBounceHorizontal = true }')
 if f.name=='LobsterTheme.swift':
  s=s.replace('@Environment(\\.accessibilityReduceMotion) private var reduceMotion',
      'private var reduceMotion: Bool { ProcessInfo.processInfo.arguments.contains("--reduced-motion") || UIAccessibility.isReduceMotionEnabled }')
 f.write_text(s)
f=root/'LobsterAI/Cloud/CloudWorkspace.swift'
f.write_text(f.read_text()+"""
extension CloudWorkspace {
    func seedCloudSharingReview(key: String) {
        preferenceKey = "review.cloudSharing." + key
        isCloud = true
        capabilities = try! JSONDecoder().decode(CloudCapabilities.self, from: Data(
            #"{"environmentId":"fixture","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true}}"#.utf8))
        let catalog = try! JSONDecoder().decode(CloudCatalog.self, from: Data(
            #"{"catalogVersion":"1","executionModes":[{"executionMode":"standard","models":[{"modelRef":"ds","version":"1","displayName":"DeepSeek-V4.1-Flash"}]}]}"#.utf8))
        apply(catalog)
        discovery = .ready
    }
}
""")
f=root/'LobsterAI/Remote/RemoteSessionsViewModel.swift'
f.write_text(f.read_text()+Path(__file__).with_name('Fixture.swift').read_text())
shutil.copy(Path(__file__).with_name('Harness.swift'),root)
shutil.copy(Path(__file__).with_name('SyncStateUITests.swift'),root)
(root/'create.rb').write_text('''require 'xcodeproj'
root=ARGV.fetch(0)
p=Xcodeproj::Project.new("#{root}/SyncReview.xcodeproj")
a=p.new_target(:application,'SyncReview',:ios,'15.0')
t=p.new_target(:ui_test_bundle,'SyncStateUITests',:ios,'15.0');t.add_dependency(a)
original = Xcodeproj::Project.open('LobsterAI.xcodeproj')
production = original.targets.find { |t| t.name == 'LobsterAI' }
production.package_product_dependencies.each do |dependency|
 package = p.new(Xcodeproj::Project::Object::XCRemoteSwiftPackageReference)
 package.repositoryURL = dependency.package.repositoryURL
 package.requirement = dependency.package.requirement.dup
 p.root_object.package_references << package
 product = p.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
 product.product_name = dependency.product_name
 product.package = package
 a.package_product_dependencies << product
 build_file = p.new(Xcodeproj::Project::Object::PBXBuildFile)
 build_file.product_ref = product
 a.frameworks_build_phase.files << build_file
end
Dir.glob("#{root}/**/*.swift").each do |f|
 target=File.basename(f)=='SyncStateUITests.swift' ? t : a
 target.source_build_phase.add_file_reference(p.main_group.new_file(f))
end
['zh-Hans.lproj','en.lproj','Assets.xcassets','Resources/MarkdownAssets'].each do |f|
 a.resources_build_phase.add_file_reference(p.main_group.new_file("#{root}/LobsterAI/#{f}"))
end
[a,t].each do |target|
 target.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER']="local.review.#{target.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE']='YES'
  c.build_settings['SWIFT_VERSION']='5.0'
  c.build_settings['CURRENT_PROJECT_VERSION']='1'
  c.build_settings['MARKETING_VERSION']='1.0'
  c.build_settings['CODE_SIGNING_ALLOWED']='NO'
  c.build_settings['TARGETED_DEVICE_FAMILY']='1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation']='YES'
  c.build_settings['INFOPLIST_KEY_UIApplicationSceneManifest_Generation']='YES'
  c.build_settings['INFOPLIST_KEY_UISupportedInterfaceOrientations']='UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight'
  c.build_settings['TEST_TARGET_NAME']=a.name if target==t
 end
end
p.save
s=Xcodeproj::XCScheme.new;s.add_build_target(a);s.set_launch_target(a);s.add_test_target(t);s.save_as(p.path,'SyncReview',true)
''')
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(f'UI review artifacts: {root}',flush=True)
with (root/'test.log').open('w') as log:
 r=subprocess.run(['xcodebuild','-project',str(root/'SyncReview.xcodeproj'),'-scheme','SyncReview','-destination',f'platform=iOS Simulator,id={args.device}','-derivedDataPath',str(root/'build'),'-resultBundlePath',str(root/'results.xcresult'),'-parallel-testing-enabled','NO','-collect-test-diagnostics','never'] + [f'-only-testing:SyncStateUITests/SyncStateUITests/{name}' for name in args.only] + ['test'],stdout=log,stderr=subprocess.STDOUT)
for l in (root/'test.log').read_text().splitlines():
 if l.startswith('Test Case ') or 'Executed ' in l or '** TEST ' in l or 'error:' in l: print(l)
if (root/'results.xcresult').exists():subprocess.run(['xcrun','xcresulttool','export','attachments','--path',str(root/'results.xcresult'),'--output-path',str(root/'screenshots')])
raise SystemExit(r.returncode)
