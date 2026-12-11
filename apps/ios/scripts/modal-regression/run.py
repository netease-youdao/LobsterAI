#!/usr/bin/env python3
"""Exercise shared production dialogs and the native login bridge without network requests."""
import argparse
import plistlib
from pathlib import Path
import shutil
import subprocess
import tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--internal-root', type=Path, required=True)
parser.add_argument('--only', action='append', default=[])
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='modal-regression-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
shutil.copy(repo / 'LobsterAI/DesignSystem/LobsterTheme.swift', root)
shutil.copy(repo / 'LobsterAI/DesignSystem/LobsterIcon.swift', root)
typography = (repo / 'LobsterAI/App/AppAppearanceStore.swift').read_text()
(root / 'Typography.swift').write_text('import SwiftUI\nimport UIKit\n' + typography[typography.index('enum LobsterTypography {'):typography.index('private struct AppSystemSizeCategoryKey')])
for name in ['Harness.swift', 'ModalUITests.swift']:
    shutil.copy(Path(__file__).with_name(name), root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
shutil.copytree(args.internal_root / 'Resources/LoginAssets.xcassets/NetEaseEmployee.imageset',
                root / 'Assets.xcassets/NetEaseEmployee.imageset')
native = args.internal_root / 'Sources/NativeLogin'
shutil.copy(native / 'NativeLoginViewController.swift', root)
account = (native / 'LobsterNativeAccount.swift').read_text()
models = account[account.index('public struct NativeLoginDialogAction'):account.index('public final class LobsterNativeAccount')]
models += account[account.index('struct LoginUser {'):account.index('enum L10n {')]
service = (native / 'NativeLoginService.swift').read_text()
models += service[service.index('enum NativeLoginFailure:'):service.index('/// Phone verification')]
(root / 'NativeModels.swift').write_text('import UIKit\nimport os.log\n' + models)
bridge = (repo / 'LobsterAI/Login/LoginIntegration.swift').read_text()
(root / 'LegalDocument.swift').write_text('import UIKit\nimport WebKit\n' + bridge[bridge.index('final class LobsterLegalDocumentPresenter {'):])
bridge = bridge[bridge.index('presentDialog: { presenter, dialog in') + len('presentDialog: '):bridge.index('            completion: completion')].rstrip().removesuffix(',')
(root / 'Bridge.swift').write_text('import SwiftUI\nlet nativeDialogBridge: NativeLoginDialogPresenter = ' + bridge + '\n')
(root / 'Localization.swift').write_text('''import Foundation
enum L10n {
    static func text(_ key: String) -> String { Bundle(path: Bundle.main.path(forResource: "zh-Hans", ofType: "lproj")!)!.localizedString(forKey: key, value: key, table: nil) }
    static func source(_ value: String) -> String { text(value) }
}
''')
with (repo / 'LobsterAI/Info.plist').open('rb') as source:
    legal_urls = {key: value for key, value in plistlib.load(source).items() if key in ['ProfilePrivacyPolicyURL', 'ProfileUserAgreementURL']}
with (root / 'Info.plist').open('wb') as target:
    plistlib.dump(legal_urls, target)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/ModalReview.xcodeproj")
app = p.new_target(:application, 'ModalReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'ModalUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'ModalUITests.swift' ? test : app
 target.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f)))
end
['zh-Hans.lproj','en.lproj','Assets.xcassets'].each do |name|
 app.resources_build_phase.add_file_reference(p.main_group.new_file(name))
end
[app,test].each do |t|
 t.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "local.review.#{t.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['INFOPLIST_FILE'] = 'Info.plist' if t == app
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
scheme.save_as(p.path, 'ModalReview', true)
''')
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(f'UI test artifacts: {root}',flush=True)
with (root/'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild','-project',str(root/'ModalReview.xcodeproj'),'-scheme','ModalReview',
        '-destination',f'platform=iOS Simulator,id={args.device}','-derivedDataPath',str(root/'build'),
        '-resultBundlePath',str(root/'results.xcresult'),'-collect-test-diagnostics','never',
        '-parallel-testing-enabled','NO','test'] + [f'-only-testing:ModalUITests/ModalUITests/{name}' for name in args.only],stdout=log,stderr=subprocess.STDOUT)
for line in (root/'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
if (root/'results.xcresult').exists():
    subprocess.run(['xcrun','xcresulttool','export','attachments','--path',str(root/'results.xcresult'),'--output-path',str(root/'screenshots')])
raise SystemExit(result.returncode)
