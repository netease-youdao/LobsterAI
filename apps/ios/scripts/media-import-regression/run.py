#!/usr/bin/env python3
"""Test production photo/video importing independently of device-only login SDKs."""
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
root = Path(tempfile.mkdtemp(prefix='media-import-regression-'))
prepare_core(repo, root)
shutil.copy(repo / "LobsterAI/App/StorageMaintenance.swift", root)
shutil.copy(repo / "LobsterAI/Remote/WrappedVideoFile.swift", root)
source = (repo / 'LobsterAI/Home/HomeView.swift').read_text()
prefix = source[:source.index('extension CloudCatalog.InputPolicy')].replace('import Toaster', '')
prefix += source[source.index('enum HomeAttachmentPolicy'):source.index('struct HomeView:')]
media = source[source.index('/// Owns the copy'):source.index('private enum ComposerTextStyle')]
(root / 'Production.swift').write_text(prefix + media)
shutil.copy(Path(__file__).with_name('MediaImportTests.swift'), root)
(root / 'Stubs.swift').write_text("""import Foundation
import os.log
enum L10n {
 static func text(_ key: String, _ args: CVarArg...) -> String { key }
 static func source(_ key: String, _ args: CVarArg...) -> String { key }
}
enum AppLog { static let renderer = OSLog.default }
""")
# Exercise the same per-attempt staging, hashing and cleanup used by desktop sends.
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
intent = models[models.index('enum RemotePreparationAttachmentIntent:'):models.index('struct RemotePreparationAttachment:')]
upload = models[models.index('struct RemoteUploadAttachment:'):models.index('enum RemoteArtifactFileError:')]
(root / 'Upload.swift').write_text('import Foundation\nimport CryptoKit\n' + intent + upload)
(root / 'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/MediaImport.xcodeproj")
t = p.new_target(:unit_test_bundle, 'MediaImportTests', :ios, '15.0')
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
scheme.save_as(p.path, 'MediaImportTests', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(f'Test artifacts: {root}', flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run([
        'xcodebuild', '-project', str(root / 'MediaImport.xcodeproj'),
        '-scheme', 'MediaImportTests', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), 'test'
    ], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if line.startswith('Test Case ') or 'Executed ' in line or '** TEST ' in line or 'error: ' in line:
        print(line)
raise SystemExit(result.returncode)
