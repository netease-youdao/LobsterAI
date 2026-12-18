#!/usr/bin/env python3
"""Render and exercise the production global deletion loading with local fixtures."""
from pathlib import Path
import argparse, shutil, subprocess, tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='deletion-ui-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
views = (repo / 'LobsterAI/Remote/RemoteSessionsView.swift').read_text()
def section(s, a, b): return s[s.index(a):s.index(b,s.index(a))]
source = 'import SwiftUI\n' + section(views, 'struct RemoteSessionDeletionLoadingView:', 'struct RemoteWorkspaceSessionView:')
appearance = (repo / 'LobsterAI/App/AppAppearanceStore.swift').read_text()
source += appearance[appearance.index('enum LobsterTypography {'):]
(root / 'Production.swift').write_text(source)
for f in ['DesignSystem/LobsterTheme.swift','DesignSystem/LobsterIcon.swift','Localization/L10n.swift','Localization/AppLanguage.swift']:
    shutil.copy(repo / 'LobsterAI' / f, root)
for f in ['zh-Hans.lproj','en.lproj','Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / f, root / f)
(root / 'App.swift').write_text('''import SwiftUI
@main struct ReviewApp: App {
 var body: some Scene { WindowGroup { Review() } }
}
struct Review: View {
 var body: some View {
  ZStack {
   VStack {
    Text("会话详情")
    Spacer()
    Button("发送") { }
   }
   .disabled(true)
   .accessibilityHidden(true)
   RemoteSessionDeletionLoadingView()
  }
  .frame(maxWidth: .infinity, maxHeight: .infinity)
  .background(LobsterTheme.Colors.surface)
  .environment(\\.sizeCategory, ProcessInfo.processInfo.arguments.contains("large") ? .accessibilityExtraExtraExtraLarge : .large)
  .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("dark") ? .dark : .light)
 }
}
''')
(root / 'DeletionUITests.swift').write_text('''import XCTest
final class DeletionUITests: XCTestCase {
 func testGlobalLoadingUsesSharedIndicatorWithoutActions() {
  let app = XCUIApplication()
  for flags in [[], ["dark"], ["large", "dark"]] {
   app.launchArguments = flags + ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
   app.launch()
   XCTAssertTrue(app.descendants(matching: .any)["session-deletion-loading"].firstMatch.waitForExistence(timeout: 5))
   XCTAssertFalse(app.buttons["确认删除"].exists)
   XCTAssertFalse(app.buttons["撤回申请"].exists)
   XCTAssertFalse(app.buttons["发送"].isHittable)
   let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
   capture.name = "deletion-loading-" + flags.joined(separator: "-")
   capture.lifetime = .keepAlways; add(capture)
   app.terminate()
  }
 }
}
''')
# Reuse the repository's standalone native review project configuration.
base = (repo / 'scripts/navigation-regression/run.py').read_text()
ruby = section(base, "(root / 'create.rb').write_text('''", "subprocess.run(['bundle'")
ruby = ruby[ruby.index("'''")+3:ruby.rindex("'''")]
ruby = ruby.replace('NavigationReview','DeletionReview').replace('NavigationUITests','DeletionUITests')
(root / 'create.rb').write_text(ruby)
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(f'UI artifacts: {root}',flush=True)
with (root/'test.log').open('w') as log:
    result=subprocess.run(['xcodebuild','-project',str(root/'DeletionReview.xcodeproj'),'-scheme','DeletionReview','-destination',f'platform=iOS Simulator,id={args.device}','-derivedDataPath',str(root/'build'),'-resultBundlePath',str(root/'results.xcresult'),'-collect-test-diagnostics','never','test'],stdout=log,stderr=subprocess.STDOUT)
for line in (root/'test.log').read_text().splitlines():
    if 'error:' in line or 'Test Case ' in line or '** TEST' in line: print(line)
subprocess.run(['xcrun','xcresulttool','export','attachments','--path',str(root/'results.xcresult'),'--output-path',str(root/'screenshots')])
raise SystemExit(result.returncode)
