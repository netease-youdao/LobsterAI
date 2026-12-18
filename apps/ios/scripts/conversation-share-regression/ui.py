#!/usr/bin/env python3
"""Exercise the production share UI with deterministic messages in an isolated app.
Uses production sharing code with a local app entry and message fixture.
An optional one-shot error is injected only into the temporary Job copy to test
failure recovery; no production debug switch, account, or network is used.
"""
import argparse, copy, json, shutil, subprocess, tempfile
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--device',required=True)
p.add_argument('--products',type=Path,required=True,help='Build/Products/Debug-iphonesimulator or Debug-iphoneos')
p.add_argument('--physical',action='store_true')
p.add_argument('--team',default='')
p.add_argument('--build-only',action='store_true')
a=p.parse_args()
if a.physical and not a.team:p.error('--physical requires --team')
repo=Path(__file__).resolve().parents[2]
root=Path(tempfile.mkdtemp(prefix='conversation-share-ui-'))
source=(repo/'LobsterAI/Remote/RemoteSessionsViewModel.swift').read_text()
snapshot={'session':{'sessionId':'share-review','deviceId':'local-fixture','deviceName':'Mac','deviceHostName':'mac.local','devicePlatform':'macos','deviceAppVersion':'1','deviceMetadataVersion':'1','title':'用贝叶斯公式理解概率','origin':'desktop','preview':'','createdAt':'2026-11-13T00:00:00Z','updatedAt':'2026-11-13T00:00:00Z','localStatus':'idle','controlVersion':'1','latestSeq':'10','syncStatus':'synced','syncedAt':'2026-11-13T00:00:00Z','run':None},'snapshotSeq':'10','messages':{'items':[],'beforeCursor':None},'tools':[],'pendingApprovals':[],'serverTime':'2026-11-13T00:00:00Z'}
answer=r'''贝叶斯公式帮助我们在获得新证据后，更新对一件事的判断。

### 从已有判断出发

$$P(A \mid B) = \frac{P(B \mid A)P(A)}{P(B)}$$

其中，P(A) 是先验概率，P(A | B) 是看到证据 B 之后的后验概率。

### 把公式放进例子

| 指标 | 含义 | 示例 |
| --- | --- | --- |
| 先验概率 | 原有判断 | 1% |
| 似然 | 证据的可能性 | 90% |
| 后验概率 | 更新后的判断 | 约 15.4% |

先有判断，再观察证据，最后更新判断。
'''
def msg(id,role,text,ordinal):return {'messageId':id,'ordinal':str(ordinal),'revision':'1','runId':'run-1','role':role,'status':'completed','contentState':'complete','createdAt':'2026-11-13T00:00:00Z','projectionVersion':4,'blocks':[{'type':'markdown' if role=='assistant' else 'text','text':text}],'preview':''}
snapshot['messages']['items']=[msg('question','user','用一个简单的例子，解释贝叶斯公式。',1),msg('answer','assistant',answer,2),msg('next','user','再举一个生活中的例子。',3)]
(root/'fixture.json').write_text(json.dumps(snapshot,ensure_ascii=False))
long_question = '请详细解释贝叶斯公式的含义，逐项说明先验概率、似然和后验概率之间的关系，并给出完整推导、计算过程和多个生活实例。' * 3 + '问题结束。'
long_answer = '长回复首行：下面完整展示推导与示例。\n\n' + '\n\n'.join(
    f'### 第 {i+1} 节\n\n完整保留第 {i+1} 节内容。' + answer for i in range(24)) + '\n\nLONG-REPLY-END'
for name, question, response in [
    ('stress', long_question, long_answer),
    ('formula-first', '请解释这个公式。', r'$$\frac{1}{2} + \sum_{i=1}^{n} i$$' + '\n\n公式后面的解释。'),
    ('heading-first', '请解释标题。', '# 首行标题\n\n' + answer),
]:
    fixture = copy.deepcopy(snapshot)
    fixture['messages']['items'] = [msg('question','user',question,1),msg('answer','assistant',response,2)]
    (root/f'fixture-{name}.json').write_text(json.dumps(fixture,ensure_ascii=False))
source+='''
#if DEBUG
extension RemoteSessionsViewModel {
    static func shareReviewFixture() -> RemoteSessionsViewModel {
        let model = RemoteSessionsViewModel()
        let scenario = ["stress", "formula-first", "heading-first"].first { ProcessInfo.processInfo.arguments.contains($0) }
        let name = scenario.map { "fixture-" + $0 } ?? "fixture"
        let data = try! Data(contentsOf: Bundle.main.url(forResource:name,withExtension:"json")!)
        let snapshot = try! JSONDecoder().decode(RemoteSessionSnapshot.self,from:data)
        model.detail = RemoteSessionCache(session:snapshot.session,messages:snapshot.messages.items,tools:[],approvals:[],messageTombstones:[:],messagesBeforeCursor:nil,toolsNextCursor:nil,approvalsNextCursor:nil,lastAppliedSeq:"10",cacheGeneration:0)
        return model
    }
}
#endif
'''
(root/'RemoteSessionsViewModel.swift').write_text(source)
# Fault injection is confined to this temporary test host; the app has no debug override.
share_source=(repo/'LobsterAI/Remote/ConversationShareView.swift').read_text()
share_source=share_source.replace('final class ConversationShareJob: ObservableObject {',
    'final class ConversationShareJob: ObservableObject {\n    private var fixtureFailuresRemaining = 1')
share_source=share_source.replace('                guard let assets = Bundle.main.url(forResource:',
    '\n'.join([
        '                if ProcessInfo.processInfo.arguments.contains("generation-error"), fixtureFailuresRemaining > 0 {',
        '                    fixtureFailuresRemaining -= 1',
        '                    throw ConversationShareError.image',
        '                }',
        '                guard let assets = Bundle.main.url(forResource:',
    ]),1)
(root/'ConversationShareView.swift').write_text(share_source)
(root/'AppDelegate.swift').write_text((repo/'LobsterAI/AppDelegate.swift').read_text().replace('@main',''))
(root/'ReviewApp.swift').write_text('''import SwiftUI
@main struct ShareReviewApp: App {
 @StateObject private var model = RemoteSessionsViewModel.shareReviewFixture()
 init() { L10n.configure(language:.simplifiedChinese) }
 var body: some Scene {
  WindowGroup {
   ConversationShareView(viewModel:model,sessionID:"share-review",title:"用贝叶斯公式理解概率",initialMessageID:"answer")
    .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("dark") ? .dark : .light)
    .environment(\\.sizeCategory, ProcessInfo.processInfo.arguments.contains("large") ? .accessibilityExtraExtraExtraLarge : .large)
  }
 }
}
''')
shutil.copy(Path(__file__).with_name('UITests.swift'),root)
(root/'create.rb').write_text('''require 'xcodeproj'
root,repo,products,physical,team = ARGV
original = Xcodeproj::Project.open("#{repo}/LobsterAI.xcodeproj")
p = Xcodeproj::Project.new("#{root}/ShareReview.xcodeproj")
app = p.new_target(:application,'ShareReview',:ios,'15.0')
test = p.new_target(:ui_test_bundle,'ShareUITests',:ios,'15.0')
production = original.targets.find { |t| t.name == 'LobsterAI' }
production.package_product_dependencies.each do |dependency|
 package = p.new(Xcodeproj::Project::Object::XCRemoteSwiftPackageReference)
 package.repositoryURL = dependency.package.repositoryURL
 package.requirement = dependency.package.requirement.dup
 p.root_object.package_references << package
 product = p.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
 product.product_name = dependency.product_name
 product.package = package
 app.package_product_dependencies << product
 build_file = p.new(Xcodeproj::Project::Object::PBXBuildFile)
 build_file.product_ref = product
 app.frameworks_build_phase.files << build_file
end
production.source_build_phase.files.each do |f|
 path = f.file_ref.real_path.to_s
 name = File.basename(path)
 path = "#{root}/#{name}" if ['AppDelegate.swift','RemoteSessionsViewModel.swift','ConversationShareView.swift'].include?(name)
 app.source_build_phase.add_file_reference(p.main_group.new_file(path))
end
app.source_build_phase.add_file_reference(p.main_group.new_file('ReviewApp.swift'))
test.source_build_phase.add_file_reference(p.main_group.new_file('UITests.swift'))
['Assets.xcassets','zh-Hans.lproj','en.lproj','Resources/MarkdownAssets'].each do |name|
 ref=p.main_group.new_file("#{repo}/LobsterAI/#{name}")
 ref.last_known_file_type='folder' unless name.end_with?('.xcassets')
 app.resources_build_phase.add_file_reference(ref)
end
Dir.glob("#{root}/fixture*.json").each { |f| app.resources_build_phase.add_file_reference(p.main_group.new_file(File.basename(f))) }
ref=p.main_group.new_file("#{repo}/Pods/Down/Sources/Down/Resources/DownView.bundle");ref.last_known_file_type='folder';app.resources_build_phase.add_file_reference(ref)
['Down','Toaster'].each { |name| app.frameworks_build_phase.add_file_reference(p.main_group.new_file("#{products}/#{name}/#{name}.framework")) }
app.add_system_library('sqlite3')
[app,test].each do |t|
 t.build_configurations.each do |c|
 c.build_settings.merge!({'PRODUCT_BUNDLE_IDENTIFIER'=>"com.youdao.lobsterai.sharereview.#{t.name.downcase}",'GENERATE_INFOPLIST_FILE'=>'YES','INFOPLIST_KEY_UILaunchScreen_Generation'=>'YES','INFOPLIST_KEY_NSPhotoLibraryAddUsageDescription'=>'用于将分享图片保存到照片图库。','SWIFT_VERSION'=>'5.0','SWIFT_ACTIVE_COMPILATION_CONDITIONS'=>'DEBUG','ARCHS'=>'arm64','CODE_SIGNING_ALLOWED'=>physical == 'true' ? 'YES' : 'NO','CODE_SIGN_STYLE'=>'Automatic','DEVELOPMENT_TEAM'=>team,'TARGETED_DEVICE_FAMILY'=>'1,2','HEADER_SEARCH_PATHS'=>["#{repo}/Pods/Down/Sources/cmark"],'SWIFT_INCLUDE_PATHS'=>["#{repo}/Pods/Down/Sources/cmark/include"],'FRAMEWORK_SEARCH_PATHS'=>["#{products}/Down","#{products}/Toaster"]})
 end
end
test.add_dependency(app)
test.build_configurations.each { |c| c.build_settings['TEST_TARGET_NAME']='ShareReview' }
p.save
s=Xcodeproj::XCScheme.new;s.add_build_target(app);s.add_test_target(test);s.save_as(p.path,'ShareReview',true)
''')
subprocess.run(['bundle','exec','ruby',str(root/'create.rb'),str(root),str(repo),str(a.products.resolve()),str(a.physical).lower(),a.team],cwd=repo,check=True)
print(f'Share UI artifacts: {root}',flush=True)
with (root/'test.log').open('w') as log:
 result=subprocess.run(['xcodebuild','-project',str(root/'ShareReview.xcodeproj'),'-scheme','ShareReview','-destination',f'platform={"iOS" if a.physical else "iOS Simulator"},id={a.device}','-derivedDataPath',str(root/'build'),'-parallel-testing-enabled','NO',*(['-allowProvisioningUpdates'] if a.physical else []),'build-for-testing' if a.build_only else 'test'],stdout=log,stderr=subprocess.STDOUT)
for line in (root/'test.log').read_text().splitlines():
 if 'error:' in line or 'Test Case ' in line or '** TEST' in line or '** BUILD' in line:print(line)
raise SystemExit(result.returncode)
