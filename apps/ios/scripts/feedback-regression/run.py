#!/usr/bin/env python3
"""Exercise production feedback UI in a native harness without device-only login SDKs or real submissions."""
import argparse
import plistlib

from pathlib import Path
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--only', action='append', default=[], help='UI test method to run (repeatable)')
parser.add_argument('--reduce-motion', action='store_true', help='Temporarily enable simulator Reduce Motion')
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='feedback-regression-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
shutil.copy(repo / 'LobsterAI/Analytics/RLogEvent.swift', root)
(root / 'AnalyticsStub.swift').write_text('''import Foundation
struct AnalyticsOperation {
    func finish(outcome: String) {}
    func record(stage: String, outcome: String, fields: [RLogField: String] = [:]) {}
}
enum AppAnalytics {
    static func beginUserAction(_ action: RLogAction, _ fields: [RLogField: String]) -> AnalyticsOperation { AnalyticsOperation() }
    static func record(_ action: RLogAction, _ fields: [RLogField: String] = [:]) {}
    static func begin(_ action: RLogAction, _ fields: [RLogField: String] = [:]) -> AnalyticsOperation { AnalyticsOperation() }
}
''')
for path in ['Profile/ProfileModels.swift', 'Feedback/FeedbackTextEditor.swift', 'Feedback/FeedbackModels.swift', 'Feedback/FeedbackView.swift', 'Feedback/FeedbackPhotoPicker.swift',
             'DesignSystem/LobsterHaptics.swift', 'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    shutil.copy(repo / 'LobsterAI' / path, root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
shutil.copy(Path(__file__).with_name('FeedbackUITests.swift'), root)
# Use the production stack, opaque page container, navigation callbacks, help
# underlay and feedback form together; a standalone form misses double offsets.
profile = (repo / 'LobsterAI/Profile/ProfileView.swift').read_text()
shell = profile[profile.index('        GeometryReader { geometry in'):profile.index('        .allowsHitTesting(!isModalPresented)')]
container = profile[profile.index('    private func pageContainer(for destination:'):profile.index('    @ViewBuilder private func pageContent')]
actions = profile[profile.index('    private func goBack()'):profile.index('    private func logout()')]
help_view = profile[profile.index('private struct HelpFeedbackView:'):]
navigation_fixture = (repo / 'scripts/navigation-regression/Harness.swift').read_text()
probe = navigation_fixture[navigation_fixture.index('private struct HistoryMotionFrameProbe:'):navigation_fixture.index('// Match production: detail stays mounted')]
(root / 'ProfileFeedbackHarness.swift').write_text(r'''
import SwiftUI
import os.log
enum AppLog { static let renderer = OSLog(subsystem: "local.feedback.review", category: "renderer") }
private enum ProfilePage: Hashable { case mine, help, feedback, fontSize, modelPricing, purchase }
struct ProfileFeedbackHarness: View {
    @ObservedObject var loginClient: LoginClient
    @ObservedObject var model: FeedbackViewModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var navigationPath: [ProfilePage] = [.mine, .help, .feedback]
    @State private var navigationUnlockedAt = Date.distantPast
    @State private var returningPage: ProfilePage?
    @State private var feedbackBackGuard = LobsterBackGuard()
    @State private var feedbackBackRequest = 0
    @State private var frames = "waiting"
    private let pageBackground = LobsterTheme.Colors.surface
    private var page: ProfilePage { navigationPath.last ?? .mine }
    private func close() {}
    var body: some View {
''' + shell + r'''
        .overlay(alignment: .bottomTrailing) {
            if page != .feedback {
                VStack {
                    Text("Closed").accessibilityIdentifier("closed")
                    Text(frames).accessibilityIdentifier("feedback.return.frames")
                }.allowsHitTesting(false)
            }
        }
    }
    @ViewBuilder private func pageContent(for destination: ProfilePage) -> some View {
        if destination == .feedback {
            FeedbackView(loginClient: loginClient, model: model, backRequest: feedbackBackRequest, close: goBack)
                .overlay(alignment: .topLeading) {
                    HistoryMotionFrameProbe(isPresented: returningPage == nil) { frames = $0 }
                        .frame(width: 2, height: 2).allowsHitTesting(false)
                }
        } else if destination == .mine {
            Text(L10n.text("profile.title"))
        } else { HelpFeedbackView(openFeedback: { navigate(to: .feedback) }) }
    }
    private func navigationBar(for destination: ProfilePage) -> some View {
        ZStack {
            Text(L10n.text(destination == .mine ? "profile.title" : "help.title")).lobsterFont(.navigationTitle)
            HStack { LobsterNavigationBackButton(action: goBack); Spacer() }
        }.frame(height: 56).padding(.horizontal, 8)
    }
''' + container + actions + '\n}\n' + help_view + probe)
(root / 'Harness.swift').write_text('''import SwiftUI
struct LoginUser { let userID = "ui-test" }
final class LoginClient: ObservableObject {
    @Published var currentUser: LoginUser? = LoginUser()
    var isLoginInProgress = false
    var isClosingAccount = false
    func login(_ completion: (Bool) -> Void) { completion(true) }
}
enum RemoteAuthService { static func ownerKey(for user: LoginUser) -> String { user.userID } }
final class LobsterLegalDocumentPresenter {
    static let shared = LobsterLegalDocumentPresenter()
    func present(url: URL, title: String) {
        let root = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.windows.first { $0.isKeyWindow }?.rootViewController
        let alert = UIAlertController(title: title, message: url.absoluteString, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "完成", style: .default))
        root?.present(alert, animated: true)
    }
}
@MainActor final class FeedbackService: FeedbackSubmitting {
    func submit(_ draft: FeedbackDraft, user: LoginUser, stage: @escaping (FeedbackStage) -> Void) async throws -> Int64 {
        stage(draft.includeLogs ? .logs : .uploading)
        try await Task.sleep(nanoseconds: ProcessInfo.processInfo.arguments.contains("--slow-submit") ? 5_000_000_000 : 300_000_000)
        stage(.uploading)
        if draft.includeLogs && ProcessInfo.processInfo.arguments.contains("--logs-too-large") { throw FeedbackFailure.logsSize }
        if ProcessInfo.processInfo.arguments.contains("--failure") { throw FeedbackFailure.offline }
        return 12345
    }
}
final class HarnessAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        ProcessInfo.processInfo.arguments.contains("--landscape") ? .landscapeLeft : .allButUpsideDown
    }
}
@main struct FeedbackHarness: App {
    @UIApplicationDelegateAdaptor(HarnessAppDelegate.self) private var appDelegate
    @StateObject private var login = LoginClient()
    @StateObject private var model = FeedbackViewModel(service: FeedbackService())
    var body: some Scene {
        WindowGroup {
            ProfileFeedbackHarness(loginClient: login, model: model)
            .environment(\\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
            .frame(width: ProcessInfo.processInfo.arguments.contains("--comparison") ? 375 : (ProcessInfo.processInfo.arguments.contains("--compact") ? 320 : nil),
                   height: ProcessInfo.processInfo.arguments.contains("--compact") ? 568 : nil)
            .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
            .onAppear {
                L10n.configure(language: .simplifiedChinese)
                if ProcessInfo.processInfo.arguments.contains("--draft") {
                    model.setContent("Unsaved draft")
                }
                if ProcessInfo.processInfo.arguments.contains("--landscape") {
                    DispatchQueue.main.async {
                        if #available(iOS 16.0, *), let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                            scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft))
                        }
                    }
                }
                if ProcessInfo.processInfo.arguments.contains("--images"), let id = model.beginImport() {
                    let data = UIGraphicsImageRenderer(size:CGSize(width:320,height:180)).pngData { context in
                        UIColor.systemBlue.setFill(); context.fill(CGRect(x:0,y:0,width:320,height:180))
                    }
                    model.finishImport(id,result:.success([FeedbackImage(data:data,mimeType:"image/png",thumbnail:data)]))
                }
                if ProcessInfo.processInfo.arguments.contains("--pending-image") {
                    model.setContent("Draft during photo loading")
                    _ = model.beginImport()
                }
                let arguments = ProcessInfo.processInfo.arguments
                if let flag = arguments.firstIndex(of: "--preview-error"), arguments.indices.contains(flag + 1),
                   let failure = FeedbackFailure(rawValue: arguments[flag + 1]) {
                    model.setContent("添加图片后提交反馈时遇到问题，希望协助排查。")
                    // Preview the production error presentation without uploading any feedback.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                        if failure == .textLimit {
                            model.setContent(String(repeating: "反馈内容测试", count: 1667))
                        } else { model.report(failure) }
                    }
                }
            }
        }
    }
}
''')
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/FeedbackReview.xcodeproj")
app = p.new_target(:application, 'FeedbackReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'FeedbackUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 target = File.basename(f) == 'FeedbackUITests.swift' ? test : app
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
scheme.save_as(p.path, 'FeedbackReview', true)
''')
# Use the same document configuration as the real app.
privacy_url = plistlib.loads((repo / 'LobsterAI/Info.plist').read_bytes())['ProfilePrivacyPolicyURL']
(root / 'Info.plist').write_bytes(plistlib.dumps({'ProfilePrivacyPolicyURL': privacy_url}))
ruby = (root / 'create.rb').read_text().replace("c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'",
    "c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'\n  c.build_settings['INFOPLIST_FILE'] = 'Info.plist' if t == app")
(root / 'create.rb').write_text(ruby)
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(f'UI test artifacts: {root}',flush=True)
motion_command = ['xcrun', 'simctl', 'spawn', args.device, 'defaults']
previous_motion = None
try:
    if args.reduce_motion:
        previous_motion = subprocess.run(motion_command + ['read', 'com.apple.Accessibility', 'ReduceMotionEnabled'], capture_output=True, text=True).stdout.strip()
        subprocess.run(motion_command + ['write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true'], check=True)
    with (root/'test.log').open('w') as log:
        result = subprocess.run(['xcodebuild','-project',str(root/'FeedbackReview.xcodeproj'),'-scheme','FeedbackReview',
            '-destination',f'platform=iOS Simulator,id={args.device}','-derivedDataPath',str(root/'build'),
            '-resultBundlePath',str(root/'results.xcresult'),'-collect-test-diagnostics','never','test'] + [f'-only-testing:FeedbackUITests/FeedbackUITests/{name}' for name in args.only],stdout=log,stderr=subprocess.STDOUT)
finally:
    if previous_motion is not None:
        if previous_motion:
            subprocess.run(motion_command + ['write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true' if previous_motion == '1' else 'false'], check=True)
        else:
            subprocess.run(motion_command + ['delete', 'com.apple.Accessibility', 'ReduceMotionEnabled'], check=True)
for line in (root/'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
subprocess.run(['xcrun','xcresulttool','export','attachments','--path',str(root/'results.xcresult'),'--output-path',str(root/'screenshots')])
raise SystemExit(result.returncode)
