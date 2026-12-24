#!/usr/bin/env python3
"""Run production composer UIKit code in isolation from device-only login SDKs.

Usage: python3 scripts/composer-regression/run.py --device <simulator-uuid>
Requires Xcode and the repository's bundled xcodeproj Ruby gem.
"""
import argparse
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from analytics_regression_support import prepare_core
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True, help='Available iOS Simulator UUID')
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='composer-regression-'))
prepare_core(repo, root)
shutil.copy(repo / 'LobsterAI/DesignSystem/LobsterHaptics.swift', root)
shutil.copy(repo / 'LobsterAI/Analytics/RLogEvent.swift', root)
home_source = (repo / 'LobsterAI/Home/HomeView.swift').read_text()
source = home_source
start = source.index('private enum ComposerTextStyle')
end = source.index('\nprivate enum Keyboard', start)
source = source[start:end]
for declaration in ('final class ComposerTouchObserver', 'final class ComposerUIKitTextView',
                    'struct ComposerTextEditor'):
    source = source.replace('private ' + declaration, declaration)
# Only app-wide appearance/localization/logging dependencies are substituted.
# Editor, coordinator, touch observer and text attributes come from production.
stubs = '''import SwiftUI
import UIKit
import AVFoundation
import Combine
import os.log

enum CloudCatalog { struct Skill: Hashable { let id: String; let version: String } }
typealias HomeRecentTaskButtonStyle = PlainButtonStyle
typealias LobsterScalePressStyle = PlainButtonStyle
enum L10n { static func text(_ key: String, _ arguments: CVarArg...) -> String { key }; static func source(_ key: String) -> String { key } }
enum AppLog { static let renderer = OSLog.default; static let speech = OSLog.default; static let home = OSLog.default }
enum LobsterTheme {
    enum Colors {
        static let composerTextUI = UIColor.label
        static let catalogAccent = Color.blue
        static let homeAuxiliarySurface = Color.gray
        static let accentUI = UIColor.blue
        static let generationNoticeText = Color.gray
        static let accent = Color.blue
        static let composerBorder = Color.gray
        static let composerFocusedBorder = Color.gray
        static let composerContextSurface = Color(white: 0.95)
        static let composerContextInnerBorder = Color.gray.opacity(0.3)
        static let composerFocusGlow = Color.clear
        static let composerShadow = Color.clear
        static let composerSendForeground = Color.white
        static let composerSendBackground = Color.black
        static let composerSendDisabledForeground = Color.white
        static let composerSendDisabledBackground = Color.gray
        static let surfaceShadow = Color.clear
        static let elevatedSurface = Color.white
        static let secondarySurface = Color.gray
        static let subtleBorder = Color.gray
        static let supportingIcon = Color.gray
        static let primaryText = Color.primary
        static let secondaryText = Color.secondary
        static let tertiaryText = Color.secondary
        static let surface = Color.gray
        static let modalButtonSurface = Color.gray.opacity(0.15)
        static let notification = Color.red
    }
    enum Spacing { static let small: CGFloat = 8 }
    enum Motion {
        static let snappy: Animation = .easeOut(duration: 0.2)
        static let smooth: Animation = .easeOut(duration: 0.25)
    }
    enum Metrics { static let contentWidth: CGFloat = 600 }
}
enum LobsterTypography {
    case generationNotice, secondaryBody
    var pointSize: CGFloat { self == .secondaryBody ? 14 : 10 }
    func uiFont(at size: CGFloat) -> UIFont { .systemFont(ofSize: size) }
}
enum HomeVisualMetrics {
    static let composerRadius: CGFloat = 16
    static let horizontalPadding: CGFloat = 16
}
enum ComposerTestMicrophone { static var permissionWasGranted = true }
enum LobsterIconName { case puzzle, close, compose, sendArrow, arrowUp, circlePlus, composerAdd, composerCamera, keyboard, microphone, stopFilled, composerCollapse, composerExpand, documentFilled, folderFilled, search, computer, video, chartPie, palette, messagePlus, history, grid, devices, briefcase, cpu, waveform, homeCapabilityData, homeCapabilityResearch, homeCapabilityWebsite, homeCapabilityImage }
struct LobsterIcon: View {
    init(_ name: LobsterIconName, size: CGFloat) {}
    var body: some View { Color.clear.frame(width: 24, height: 24) }
}
typealias LobsterAlert = Alert
extension View {
    func lobsterAlert(isPresented: Binding<Bool>, content: @escaping () -> LobsterAlert) -> some View {
        alert(isPresented: isPresented, content: content)
    }
    func lobsterPresentationSurface() -> some View { self }
    func lobsterDuoLayoutScope() -> some View { self }
    func lobsterFont(_ typography: LobsterTypography) -> some View {
        font(.system(size: typography.pointSize))
    }
    func lobsterFont(size: CGFloat, weight: Font.Weight = .regular) -> some View {
        font(.system(size: size, weight: weight))
    }
}
struct HomeAttachment: Identifiable { let id = UUID() }
struct AttachmentPreviewStrip: View {
    let attachments: [HomeAttachment]
    let remove: (HomeAttachment) -> Void
    var body: some View { Color.clear.frame(height: 76) }
}
enum Keyboard {
    enum Source { case voiceModeSelected, taskStopped, cameraSelected, conversationReturn, composerSubmitted, backgroundTapped }
    static func dismiss(source: Source) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}
struct Toast { let text: String; let duration: Double; func show() {} }
enum RemoteListDiagnostics { static func record(_ text: String) {} }
enum DiagnosticLog { static func record(_ text: String) {} }
final class ComposerTestActionProbeView: UIView {
    var action: (() -> Void)?
    var isActionEnabled = true
}
struct ComposerTestActionProbe: UIViewRepresentable {
    let id: String
    let isEnabled: Bool
    let action: () -> Void
    func makeUIView(context: Context) -> ComposerTestActionProbeView {
        let view = ComposerTestActionProbeView()
        view.isUserInteractionEnabled = false
        updateUIView(view, context: context)
        return view
    }
    func updateUIView(_ view: ComposerTestActionProbeView, context: Context) {
        view.accessibilityIdentifier = id
        view.isActionEnabled = isEnabled
        view.action = action
    }
}
final class AppAppearanceStore {
    static let shared = AppAppearanceStore()
    let uiContentSizeCategory = UIContentSizeCategory.large
}
'''
theme = (repo / 'LobsterAI/DesignSystem/LobsterTheme.swift').read_text()
surface = theme[theme.index('struct ComposerSurface:'):theme.index('private struct LobsterAlertView:')]
footer_end = theme.index('\n}', theme.index('struct ComposerGenerationNotice: View')) + len('\n}')
footer = theme[theme.index('private struct ComposerNoticeBottomSafeAreaKey'):footer_end]
composer = home_source[home_source.index('struct TaskComposerStopControl'):home_source.index('\nstruct AttachmentMenu:')]
# Attach non-interactive probes to the live SwiftUI voice buttons so hostless
# UIKit tests can verify button visibility and invoke their real state-bound actions.
composer = composer.replace(
    '.accessibilityIdentifier("composer.voiceButton")',
    '.accessibilityIdentifier("composer.voiceButton").background(ComposerTestActionProbe(id: "composer.voiceButton", isEnabled: canStartVoiceInput && !isPreparingVoiceInput, action: startVoiceDictation))'
)
composer = composer.replace(
    '.accessibilityIdentifier("composer.voiceCancelButton")',
    '.accessibilityIdentifier("composer.voiceCancelButton").background(ComposerTestActionProbe(id: "composer.voiceCancelButton", isEnabled: true, action: cancelVoiceDictationByUser))'
)
composer = composer.replace(
    '.accessibilityIdentifier("composer.voiceFinishButton")',
    '.accessibilityIdentifier("composer.voiceFinishButton").background(ComposerTestActionProbe(id: "composer.voiceFinishButton", isEnabled: !isFinalizing, action: finishVoiceDictation))'
)
dismiss_start = home_source.index('private struct HomeKeyboardDismissArea:')
dismiss_area = home_source[dismiss_start:home_source.index('\n}', dismiss_start) + len('\n}')]
(root / 'Composer.swift').write_text(stubs + source + '\n' + surface + '\n' + footer + '\n' + composer + '\n' + dismiss_area)
shutil.copy(Path(__file__).with_name('ComposerReviewTests.swift'), root)
shutil.copy(Path(__file__).with_name('DirectVoiceComposerTests.swift'), root)
shutil.copy(Path(__file__).with_name('TaskComposerIntegrationTests.swift'), root)
shutil.copy(repo / 'LobsterAI/App/ComposerInputModeStore.swift', root)
shutil.copy(repo / 'LobsterAI/Remote/ModelIconCatalog.swift', root)
for name in ('VoiceHoldTouchSurface', 'VoiceHoldTrackingState', 'HomeViewModel', 'HomeModels', 'HomeContentProvider'):
    shutil.copy(repo / f'LobsterAI/Home/{name}.swift', root)
for name in ('VoiceHoldGestureTests', 'VoiceHoldTrackingStateTests', 'ComposerInputModeStoreTests'):
    shutil.copy(repo / f'LobsterAITests/{name}.swift', root)
voice = (repo / 'LobsterAI/Home/VoiceInputController.swift').read_text()
voice = voice[:voice.index('struct MobileAsrRecognizeResponse')]
# Recording/network services are injected fakes; the controller is production code.
voice += '''
final class OnlineSpeechTranscriptionService: SpeechTranscriptionServicing {
    func prepare(completion: @escaping (Result<Void, SpeechTranscriptionError>) -> Void) { completion(.failure(.audioInputUnavailable)) }
    func start(partialResult: @escaping (String) -> Void,
               completion: @escaping (Result<String, SpeechTranscriptionError>) -> Void) throws { throw SpeechTranscriptionError.audioInputUnavailable }
    func finish() {}
    func cancel() {}
}
'''
(root / 'VoiceInputController.swift').write_text(voice)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/ComposerReview.xcodeproj")
t = p.new_target(:unit_test_bundle, 'ComposerReviewTests', :ios, '15.0')
Dir.glob("#{root}/*.swift").each { |f| t.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f))) }
t.build_configurations.each do |c|
 c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'local.review.composer.tests'
 c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
 c.build_settings['SWIFT_VERSION'] = '5.0'
 c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
 c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
end
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(t)
scheme.add_test_target(t)
scheme.save_as(p.path, 'ComposerReviewTests', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'Test artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run([
        'xcodebuild', '-project', str(root / 'ComposerReview.xcodeproj'),
        '-scheme', 'ComposerReviewTests', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), 'test'
    ], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
raise SystemExit(result.returncode)
