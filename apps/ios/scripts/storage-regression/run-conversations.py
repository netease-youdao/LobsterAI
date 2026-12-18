#!/usr/bin/env python3
"""Run real conversation/store regressions in an isolated simulator test project."""
import argparse
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='conversation-cache-tests-'))
# The repository's standalone test target omits the Color extension required by
# LobsterIcon. Include that exact production extension only in this isolated target.
source = (repo / 'LobsterAI/DesignSystem/LobsterTheme.swift').read_text()
color = source[source.index('extension Color {'):source.index('/// Informational state,')]
(root / 'TestDynamicColor.swift').write_text('import SwiftUI\n' + color)
(root / 'create.rb').write_text(r'''
require 'xcodeproj'
require 'fileutils'
root = ARGV.fetch(0)
p = Xcodeproj::Project.open('LobsterAI.xcodeproj')
p.files.each do |f|
 if ['<group>', 'SOURCE_ROOT'].include?(f.source_tree)
  path = f.real_path.to_s
  f.path = path
  f.source_tree = '<absolute>'
 end
end
t = p.targets.find { |target| target.name == 'LobsterAITests' }
t.source_build_phase.add_file_reference(p.main_group.new_file(root + '/TestDynamicColor.swift'))
p.save(root + '/ConversationTests.xcodeproj')
FileUtils.mkdir_p(root + '/ConversationTests.xcodeproj/xcshareddata/xcschemes')
scheme = File.read('LobsterAI.xcodeproj/xcshareddata/xcschemes/LobsterAITests.xcscheme')
File.write(root + '/ConversationTests.xcodeproj/xcshareddata/xcschemes/LobsterAITests.xcscheme',
 scheme.gsub('container:LobsterAI.xcodeproj', 'container:ConversationTests.xcodeproj'))
''')
subprocess.run(['bundle', 'exec', 'ruby', str(root / 'create.rb'), str(root)], cwd=repo, check=True)
print(root, flush=True)
with (root / 'test.log').open('w') as log:
    result = subprocess.run(['xcodebuild', '-project', str(root / 'ConversationTests.xcodeproj'),
        '-scheme', 'LobsterAITests', '-destination', f'platform=iOS Simulator,id={args.device}',
        '-derivedDataPath', str(root / 'build'), 'CODE_SIGNING_ALLOWED=NO',
        '-only-testing:LobsterAITests/RemoteStoreTests', '-only-testing:LobsterAITests/RemoteSessionModelsTests',
        '-only-testing:LobsterAITests/DiagnosticLogStoreTests', 'test'], stdout=log, stderr=subprocess.STDOUT)
for line in (root / 'test.log').read_text().splitlines():
    if 'error:' in line or 'Executed ' in line or '** TEST' in line: print(line)
raise SystemExit(result.returncode)
