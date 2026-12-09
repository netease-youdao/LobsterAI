#!/usr/bin/env python3
"""Compile the production adaptive layout helpers in isolated XCTest (no UI automation)."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='duo-layout-tests-'))
theme = (repo / 'LobsterAI/DesignSystem/LobsterTheme.swift').read_text()
(root / 'Layout.swift').write_text(theme[:theme.index('enum LobsterTheme {')])
shutil.copy(Path(__file__).with_name('LayoutTests.swift'), root)
(root / 'create.rb').write_text('''require 'xcodeproj'
r = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{r}/LayoutReview.xcodeproj")
t = p.new_target(:unit_test_bundle, 'DuoLayoutTests', :ios, '16.0')
Dir.glob("#{r}/*.swift").each { |f| t.source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f))) }
t.build_configurations.each do |c|
 c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'local.review.DuoLayoutTests'
 c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
 c.build_settings['SWIFT_VERSION'] = '5.0'
 c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
end
p.save
s = Xcodeproj::XCScheme.new
s.add_build_target(t)
s.add_test_target(t)
s.save_as(p.path, 'DuoLayoutTests', true)
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'LayoutReview.xcodeproj'),
        '-scheme', 'DuoLayoutTests', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), 'test'], stdout=log, stderr=subprocess.STDOUT)
print(root)
for line in (root / 'test.log').read_text().splitlines():
    if 'Test Case ' in line or 'Executed ' in line or '** TEST ' in line or 'error:' in line:
        print(line)
raise SystemExit(result.returncode)
