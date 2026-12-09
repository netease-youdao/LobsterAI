#!/usr/bin/env python3
"""Render and exercise the production storage page in an isolated, offline iOS app."""
import argparse
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from analytics_regression_support import prepare_core
import shutil
import subprocess
import tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='storage-ui-'))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
prepare_core(repo, root)
for path in ['App/StorageMaintenance.swift', 'App/DiagnosticLogStore.swift', 'Profile/StorageSpaceView.swift',
             'DesignSystem/LobsterTheme.swift', 'DesignSystem/LobsterIcon.swift', 'App/AppAppearanceStore.swift',
             'Analytics/RLogEvent.swift', 'Localization/AppLanguage.swift', 'Localization/L10n.swift']:
    shutil.copy(repo / 'LobsterAI' / path, root)
for folder in ['zh-Hans.lproj', 'en.lproj', 'Assets.xcassets']:
    shutil.copytree(repo / 'LobsterAI' / folder, root / folder)
(root / 'Harness.swift').write_text(r'''
import SwiftUI
import os.log
enum AppLog { static let renderer = OSLog(subsystem: "local.storage.review", category: "renderer") }
// UI-only conversation fixture; database semantics are covered by RemoteStoreTests.
final class RemoteStore {
    static let shared = RemoteStore()
    struct Report { let bytes: Int64; let compacted: Bool }
    private var bytes: Int64 = 65_536
    func maintainConversationCache(remove: Bool, completion: @escaping (Result<Report, Error>) -> Void) {
        let previous = bytes
        if remove { bytes = 0 }
        DispatchQueue.main.async { completion(.success(Report(bytes: previous, compacted: true))) }
    }
}
struct DialogReview: View {
    @State private var shown = false
    @State private var result = "未操作"
    var body: some View {
        VStack {
            Text(result).accessibilityIdentifier("dialog.result")
            Button("打开确认") { shown = true }
        }.lobsterAlert(isPresented: $shown) {
            LobsterAlert(title: Text("未保存的更改"), message: Text("离开后，当前修改将丢失。"),
                primaryButton: .destructive(Text("放弃更改")) { result = "已放弃" },
                secondaryButton: .cancel(Text("继续编辑")) { result = "继续编辑" })
        }
    }
}
@main struct StorageReview: App {
    init() {
        DiagnosticLog.configureAccount("fixture")
        DiagnosticLog.record("storage_fixture")
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var cache = base.appendingPathComponent("LobsterAI/Remote/ArtifactCache")
        for _ in 0..<4 { cache.appendPathComponent(String(repeating: "a", count: 64)) }
        try! FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
        try! Data("{\"complete\":true}".utf8).write(to: cache.appendingPathComponent("metadata.json"))
        try! Data(repeating: 1, count: 1024 * 1024).write(to: cache.appendingPathComponent("content.pdf"))
    }
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 0) {
                Text(L10n.text("storage.title")).lobsterFont(.navigationTitle).frame(minHeight: 56).fixedSize(horizontal: false, vertical: true)
                if CommandLine.arguments.contains("dialogs") { DialogReview() }
                else { StorageSpaceView() }
            }
            .background(LobsterTheme.Colors.surface)
            .preferredColorScheme(CommandLine.arguments.contains("dark") ? .dark : .light)
            .environment(\.sizeCategory, CommandLine.arguments.contains("large") ? .accessibilityExtraExtraExtraLarge : .large)
        }
    }
}
''')
(root / 'StorageUITests.swift').write_text(r'''
import XCTest
final class StorageUITests: XCTestCase {
    func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testTwoButtonDialogLayoutAndCallbacks() {
        let app = XCUIApplication()
        for mode in [[], ["dark"], ["large"]] {
            app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN", "dialogs"] + mode
            app.launch()
            app.buttons["打开确认"].tap()
            let cancel = app.buttons["继续编辑"]
            let confirm = app.buttons["放弃更改"]
            XCTAssertTrue(cancel.waitForExistence(timeout: 5))
            if mode.contains("large") {
                XCTAssertLessThan(cancel.frame.midY, confirm.frame.midY)
            } else {
                XCTAssertLessThan(cancel.frame.midX, confirm.frame.midX)
                XCTAssertEqual(cancel.frame.midY, confirm.frame.midY, accuracy: 1)
                XCTAssertEqual(cancel.frame.width, confirm.frame.width, accuracy: 1)
            }
            capture("dialog-" + (mode.first ?? "light"))
            cancel.tap()
            XCTAssertEqual(app.staticTexts["dialog.result"].label, "继续编辑")
            app.buttons["打开确认"].tap()
            confirm.tap()
            XCTAssertEqual(app.staticTexts["dialog.result"].label, "已放弃")
            app.terminate()
        }
    }
    func testCleanupAndAppearance() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        let clear = app.buttons["storage.clear.files"]
        XCTAssertTrue(clear.waitForExistence(timeout: 10))
        let enabled = NSPredicate(format: "enabled == true")
        expectation(for: enabled, evaluatedWith: clear)
        waitForExpectations(timeout: 10)
        capture("storage-light")
        let conversations = app.buttons["storage.clear.conversations"]
        XCTAssertTrue(conversations.isEnabled)
        conversations.tap()
        XCTAssertTrue(app.staticTexts["清理本机对话缓存，不删除远端记录。再次查看时需重新同步。"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label == %@", "清理")).allElementsBoundByIndex.last!.tap()
        expectation(for: NSPredicate(format: "enabled == false"), evaluatedWith: conversations)
        waitForExpectations(timeout: 10)
        clear.tap()
        capture("storage-confirmation")
        app.buttons["取消"].tap()
        XCTAssertTrue(clear.isEnabled)
        clear.tap()
        app.buttons.matching(NSPredicate(format: "label == %@", "清理")).allElementsBoundByIndex.last!.tap()
        let result = app.staticTexts["storage.result"]
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        XCTAssertTrue(result.label.contains("已清理"))
        app.swipeUp()
        capture("storage-cleaned")
        XCTAssertFalse(clear.isEnabled)
        let logs = app.buttons["storage.clear.logs"]
        if !logs.isHittable { app.swipeUp() }
        logs.tap()
        app.buttons.matching(NSPredicate(format: "label == %@", "清除")).allElementsBoundByIndex.last!.tap()
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        app.terminate()
        app.launchArguments += ["dark"]
        app.launch()
        XCTAssertTrue(app.buttons["storage.clear.files"].waitForExistence(timeout: 10))
        capture("storage-dark")
        app.terminate()
        app.launchArguments += ["large"]
        app.launch()
        XCTAssertTrue(app.buttons["storage.clear.files"].waitForExistence(timeout: 10))
        capture("storage-accessibility")
    }
}
''')
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/StorageReview.xcodeproj")
app = p.new_target(:application, 'StorageReview', :ios, '15.0')
test = p.new_target(:ui_test_bundle, 'StorageUITests', :ios, '15.0')
test.add_dependency(app)
Dir.glob("#{root}/*.swift").each do |f|
 t = File.basename(f) == 'StorageUITests.swift' ? test : app
 t.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f)))
end
['zh-Hans.lproj','en.lproj','Assets.xcassets'].each { |f| app.resources_build_phase.add_file_reference(p.main_group.new_file(f)) }
[app, test].each do |t|
 t.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "local.review.#{t.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['SWIFT_VERSION'] = '5.0'
  c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
  c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
 end
end
test.build_configurations.each { |c| c.build_settings['TEST_TARGET_NAME'] = 'StorageReview' }
p.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(p.path, 'StorageReview', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(root, flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'StorageReview.xcodeproj'), '-scheme', 'StorageReview',
        '-destination', f'platform=iOS Simulator,id={args.device}', '-derivedDataPath', str(root / 'build'),
        '-resultBundlePath', str(root / 'results.xcresult'), '-collect-test-diagnostics', 'never', 'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if 'error:' in line or 'Test Case ' in line or '** TEST' in line: print(line)
if (root / 'results.xcresult').exists():
    subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--path', str(root / 'results.xcresult'), '--output-path', str(root / 'screenshots')])
raise SystemExit(result.returncode)
