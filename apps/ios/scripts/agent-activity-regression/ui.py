#!/usr/bin/env python3
"""Build an offline review app using the production avatar, animation and theme colors."""
from pathlib import Path
import shutil
import subprocess
import tempfile
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='agent-activity-ui-'))
import sys
sys.path.insert(0, str(repo / "scripts"))
from expert_avatar_regression_support import prepare_offline_expert_avatars
prepare_offline_expert_avatars(repo, root)
source = (repo/'LobsterAI/DesignSystem/LobsterIcon.swift').read_text()
source = 'import SwiftUI\n' + source[source.index('struct AgentAvatarIcon: View'):]
theme = (repo/'LobsterAI/DesignSystem/LobsterTheme.swift').read_text()
source += '\nenum LobsterTheme {\n' + theme[theme.index('    enum Colors {'):theme.index('    enum Spacing {')] + '\n}\n'
source += theme[theme.index('extension Color {'):theme.index('/// Informational state')]
(root/'Production.swift').write_text(source)
shutil.copy(repo/'LobsterAI/Remote/RemoteAgentActivityAvatar.swift',root)
shutil.copy(Path(__file__).with_name('Harness.swift'),root)
shutil.copytree(repo/'LobsterAI/Assets.xcassets',root/'Assets.xcassets')
(root/'create.rb').write_text('''require 'xcodeproj'
root = ARGV.fetch(0)
p = Xcodeproj::Project.new("#{root}/Review.xcodeproj")
app = p.new_target(:application, 'Review', :ios, '15.0')
Dir.glob("#{root}/*.swift").each { |f| app.source_build_phase.add_file_reference(p.main_group.new_file(f)) }
app.resources_build_phase.add_file_reference(p.main_group.new_file('Assets.xcassets'))
app.build_configurations.each do |c|
 c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'local.review.AgentActivity'
 c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
 c.build_settings['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
 c.build_settings['SWIFT_VERSION'] = '5.0'
 c.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
 c.build_settings['TARGETED_DEVICE_FAMILY'] = '1,2'
 c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
end
p.save
''')
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root)],cwd=repo,check=True)
print(root,flush=True)
with (root/'build.log').open('w') as log:
 result = subprocess.run(['xcodebuild','-project',str(root/'Review.xcodeproj'),'-scheme','Review','-sdk','iphonesimulator','-configuration','Debug','-derivedDataPath',str(root/'build'),'build'],stdout=log,stderr=subprocess.STDOUT)
for line in (root/'build.log').read_text().splitlines():
 if 'error:' in line or '** BUILD' in line: print(line)
print(root/'build/Build/Products/Debug-iphonesimulator/Review.app')
raise SystemExit(result.returncode)
