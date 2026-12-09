#!/usr/bin/env python3
"""Run the production drawer and navigation state in a native UI harness; no account/network side effects."""
import argparse
import sys
import os
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from analytics_regression_support import prepare_core
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--only-testing', action='append', help='Run selected NavigationUITests methods; repeatable')
parser.add_argument('--reduce-motion', action='store_true', help='Temporarily enable simulator Reduce Motion and run its UI case')
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='navigation-regression-'))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
prepare_core(repo, root)
for path in ['Remote/RemoteSettingsConversation.swift', 'Remote/RemoteTaskCredits.swift', 'Remote/RemoteCreditsView.swift', 'Remote/RemoteAgentSettings.swift', 'Remote/AgentSettingsView.swift', 'Profile/ModelPricingModels.swift', 'Remote/RemoteModelPickerView.swift', 'Remote/ModelIconCatalog.swift', 'Remote/ModelIconStore.swift', 'App/AppConfiguration.swift', 'Remote/RemoteDeviceSwitcher.swift', 'Profile/DailyCheckInView.swift', 'Analytics/RLogEvent.swift', 'App/AppDrawerShell.swift', 'Remote/RemoteSessionListMenu.swift', 'App/AppNavigationState.swift', 'Home/HomeModels.swift',
             'DesignSystem/LobsterHaptics.swift', 'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    shutil.copy(repo / 'LobsterAI' / path, root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
views = (repo / 'LobsterAI/Remote/RemoteSessionsView.swift').read_text()
(root / 'RemoteDeleteSessionDialog.swift').write_text('import SwiftUI\n' + views[views.index('struct RemoteDeleteSessionDialog:'):views.index('/// Modal progress stays')])
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
app_root = (repo / 'LobsterAI/App/AppRootView.swift').read_text()
(root / 'PurchaseEnvironment.swift').write_text('import SwiftUI\n' + app_root[app_root.index('private struct OpenPurchasePageKey:'):app_root.index('struct AppRootView:')])
(root / 'PickerModels.swift').write_text('import Foundation\n' + models[models.index('struct RemoteModelInputCapabilities:'):models.index('struct RemoteModelCatalog:')])
(root / 'AgentModels.swift').write_text(
    'import Foundation\n'
    + models[models.index('enum RemoteAgentPresentation {'):models.index('enum RemoteDecimalString {')]
    + '\n'
    + models[models.index('struct RemoteAgentCatalog:'):models.index('struct RemoteInputModel:')]
)
shutil.copy(Path(__file__).with_name('AgentSettingsHarness.swift'), root)

shutil.copy(Path(__file__).with_name('BackPagePreviewHarness.swift'), root)
# Exercise the actual ProfileView navigation shell and callbacks. Substitute only
# business content/services so no login, purchase, or account changes are needed.
profile = (repo / 'LobsterAI/Profile/ProfileView.swift').read_text()
shell = profile[profile.index('        GeometryReader { geometry in'):profile.index('        .allowsHitTesting(!isModalPresented)')]
actions = profile[profile.index('    private func goBack()'):profile.index('    private func logout()')]
(root / 'ProfileBackHarness.swift').write_text(r'''
import SwiftUI
import os.log
private enum ProfilePage: Hashable { case mine, help, feedback, about }
private struct ProfileLoginFixture { var isClosingAccount = false }
struct ProfileBackHarness: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lobsterDuoEnabled) private var duo
    private let pageBackground = LobsterTheme.Colors.surface
    @State private var navigationPath: [ProfilePage] = ProcessInfo.processInfo.arguments.contains("--profile-quick-return")
        ? [.mine, .help] : [.mine]
    @State private var navigationUnlockedAt = Date.distantPast
    @State private var returningPage: ProfilePage?
    @State private var feedbackBackGuard = LobsterBackGuard()
    @State private var feedbackBackRequest = 0
    private let loginClient = ProfileLoginFixture()
    private var page: ProfilePage { navigationPath.last ?? .mine }
    @State private var closed = false
    @State private var formMoved = false
    @State private var edgeResult = "waiting"
    private func close() { closed = true }
    var body: some View {
        if closed { Text(edgeResult).accessibilityIdentifier("profile.closed") }
        else {
''' + shell + r'''
            .background(Color.white.ignoresSafeArea())
        }
    }
    private func pageContainer(for destination: ProfilePage) -> some View {
        VStack {
            HStack {
                LobsterNavigationBackButton(action: goBack)
                Text(String(describing: destination)).accessibilityIdentifier("profile.page.\(destination)")
            }.frame(height: 56)
            if destination == .mine {
                Button("帮助与反馈") { navigate(to: .help) }
                Button("关于我们") { navigate(to: .about) }
            } else if destination == .help {
                Button("意见反馈") { navigate(to: .feedback) }
                Button("返回后打开关于") {
                    goBack()
                    // XCTest normally waits for every spring to settle before tapping again.
                    DispatchQueue.main.asyncAfter(deadline: .now() + (reduceMotion ? 0.12 : 0.65)) {
                        if page == .mine { navigate(to: .about) }
                    }
                }.accessibilityIdentifier("profile.quickReturn")
            } else if destination == .feedback {
                Button("确认放弃草稿") { goBack() }
            }
            let rows = ScrollView {
                VStack { ForEach(0..<40) { Text("条目 \($0)").frame(height: 44) } }
            }
            if destination == .help && ProcessInfo.processInfo.arguments.contains("--profile-form-motion") {
                LobsterPageBody {
                    rows.frame(maxWidth: .infinity)
                        .overlay(alignment: .topLeading) {
                            ChildAnimationProbe(started: true, enteringPage: true) { formMoved = true }
                                .frame(width: 1, height: 1).allowsHitTesting(false)
                        }
                }
                Text(formMoved ? "animated" : "pending").accessibilityIdentifier("profile.form.motion")
            } else {
                rows
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .overlay {
            if destination == .mine && ProcessInfo.processInfo.arguments.contains("--profile-edge") {
                ProfileReturnEdgeProbe { clean in edgeResult = clean ? "clean" : "shaded" }
            }
        }
    }
''' + actions + '\n}\n')

shutil.copy(Path(__file__).with_name('CreditsHarness.swift'), root)
# Keep drawer activity decisions identical to production; only service data is a fixture.
activity = models[models.index('enum RemoteDecimalString {'):models.index('struct RemoteAgentSummary:')]
activity += models[models.index('enum RemoteSessionLoadingPolicy {'):models.index('struct RemoteSessionDeletionGuard:')]
commands = (repo / 'LobsterAI/Remote/RemoteCommandModels.swift').read_text()
activity += commands[commands.index('enum RemoteCommandDate {'):]
(root / 'DrawerActivityModels.swift').write_text('import Foundation\n' + activity)
(root / 'RemoteRecentSessionPolicy.swift').write_text('import Foundation\n' + models[models.index('enum RemoteRecentSessionPolicy {'):models.index('enum RemoteSessionCatalogPublicationPolicy {')])
home = (repo / 'LobsterAI/Home/HomeView.swift').read_text()
(root / 'HomeDeviceButton.swift').write_text('import SwiftUI\n' + home[home.index('struct HomeDeviceButton: View {'):])
shutil.copy(Path(__file__).with_name('NavigationUITests.swift'), root)
shutil.copy(Path(__file__).with_name('Harness.swift'), root)
shutil.copy(Path(__file__).with_name('DeviceSwitcherHarness.swift'), root)
label_start = home.index('struct ComposerConfigurationLabel: View {')
label_end = home.index('\nprivate struct ', label_start)
(root / 'ComposerConfigurationLabel.swift').write_text('import SwiftUI\n' + home[label_start:label_end])
checkin_stubs = Path(__file__).with_name('CheckInStubs.swift').read_text()
# The model-icon fixture now uses the production environment switch implementation.
start = checkin_stubs.index('enum AppConfiguration {')
end = checkin_stubs.index('enum AccountSessionRefreshError:', start)
(root / 'CheckInStubs.swift').write_text(checkin_stubs[:start] + checkin_stubs[end:])
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/NavigationReview.xcodeproj")
app = p.new_target(:application, 'NavigationReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'NavigationUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'NavigationUITests.swift' ? test : app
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
scheme.save_as(p.path, 'NavigationReview', true)
''')
gem_env = dict(os.environ, GEM_HOME=str(repo / 'vendor/bundle/ruby/2.6.0'), GEM_PATH=str(repo / 'vendor/bundle/ruby/2.6.0'))
subprocess.run(['ruby', str(root / 'create.rb'), str(root)], cwd=repo, env=gem_env, check=True)
print(f'UI test artifacts: {root}', flush=True)
motion_command = ['xcrun', 'simctl', 'spawn', args.device, 'defaults']
previous_motion = None
try:
    if args.reduce_motion:
        previous_motion = subprocess.run(motion_command + ['read', 'com.apple.Accessibility', 'ReduceMotionEnabled'], capture_output=True, text=True).stdout.strip()
        subprocess.run(motion_command + ['write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true'], check=True)
    selection = ('-only-testing:' if args.reduce_motion else '-skip-testing:') + 'NavigationUITests/NavigationUITests/testReducedMotionStillSupportsMenuAndDismissal'
    with (root / 'test.log').open('w') as log:
        selections = ['-only-testing:NavigationUITests/NavigationUITests/' + name for name in args.only_testing] if args.only_testing else [selection]
        result = subprocess.run(['xcodebuild', '-project', str(root / 'NavigationReview.xcodeproj'),
            '-scheme', 'NavigationReview', '-destination', f'platform=iOS Simulator,id={args.device}',
            '-derivedDataPath', str(root / 'build'), '-resultBundlePath', str(root / 'results.xcresult'),
            '-collect-test-diagnostics', 'never'] + selections + ['test'], stdout=log, stderr=subprocess.STDOUT)
finally:
    if previous_motion is not None:
        if previous_motion:
            subprocess.run(motion_command + ['write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true' if previous_motion == '1' else 'false'], check=True)
        else:
            subprocess.run(motion_command + ['delete', 'com.apple.Accessibility', 'ReduceMotionEnabled'], check=True)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--path', str(root / 'results.xcresult'),
                '--output-path', str(root / 'screenshots')])
raise SystemExit(result.returncode)
