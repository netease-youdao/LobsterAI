import { strict as assert } from 'node:assert';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { approvalFinding } from '../entry/src/main/ets/model/ApprovalDanger.ts';
import { approvalDetails,shownPreview } from '../entry/src/main/ets/model/ApprovalDetails.ts';
import { interfaceText } from '../entry/src/main/ets/model/InterfaceText.ts';

// Redacted text fixtures only. The presentation module has no command runner,
// transport, account or dependency on the approval submission handler.
const summary=body=>'仅本次允许在以下目录运行所列完整命令。\n<workspace>\n\n'+body;
const parse=body=>approvalDetails('Approval',summary(body));
const en=text=>interfaceText(text,'en');
const code=readFileSync(new URL('../entry/src/main/ets/components/ConversationDecisions.ets',import.meta.url),'utf8');

test('native command risk categories, severity, and product translations match Android',()=>{
  const cases=[
    ['rm -r <folder>','recursiveDelete',true],
    ['git -C <dir> push --force-with-lease','gitForcePush',true],
    ['git reset --hard','gitResetHard',true],
    ['dd if=<source> of=<dest>','diskOverwrite',true],
    ['mkfs.test <redacted>','diskFormat',true],
    ['sudo <redacted>','privilegeEscalation',false],
    ['unlink <redacted>','fileDelete',false],
    ['git push <redacted>','gitPush',false],
    ['kill <redacted>','processKill',false],
    ['chmod <mode> <redacted>','permissionChange',false]
  ];
  for (const [description,risk,destructive] of cases) {
    const details=parse(description);
    assert.equal(details.finding.risk,risk);
    assert.equal(details.destructive,destructive);
    assert.equal(details.finding.line,1);
    assert.equal(details.preview,description);
    assert.equal(details.target,'<workspace>');
    for(const label of [details.title,details.text,details.warning,details.reason]) {
      assert.ok(label);
      assert.doesNotMatch(en(label),/\p{Script=Han}/u,label);
    }
  }
});

test('quoted examples, comments, ordinary here-documents and literal server strings stay unmodified',()=>{
  for(const source of ['echo "rm -r <folder>"\n# rm <file>\nchmod 600 <private>',
      "cat <<'TEXT'\nrm -r <folder>\nTEXT",'git status','echo "git reset --hard"']) {
    assert.equal(approvalFinding(source),undefined);
    assert.equal(parse(source).reason,undefined);
  }
  const opaque=approvalDetails('取消','rm -r <folder>');
  assert.equal(opaque.text,'rm -r <folder>');
  assert.equal(opaque.title,'取消');
  assert.equal(opaque.warning,undefined);
  assert.equal(opaque.generatedTitle,undefined);
  assert.equal(approvalFinding('chmod 600 /etc/<file>').risk,'permissionChange');
});

test('embedded scripts preserve the original trigger, line number and strongest category',()=>{
  const text="cd <redacted>\npython3 - <<'END'\nimport shutil\nshutil.rmtree('<redacted>')\nEND";
  const python=parse(text);
  assert.deepEqual(python.finding,{risk:'recursiveDelete',line:4,snippet:"shutil.rmtree('<redacted>')",embedded:true});
  assert.equal(python.destructive,true);
  assert.equal(approvalFinding('node -e "fs.rmSync(name, {recursive: true})"').risk,'recursiveDelete');
  const multi=parse('cd <dir> && sudo git reset --hard && echo ok');
  assert.deepEqual(multi.finding,{risk:'gitResetHard',line:1,snippet:'sudo git reset --hard',embedded:true});
  assert.equal(en(multi.title).replace('%@',en(multi.reason)),'Run script (includes Git hard reset)');
  assert.equal(approvalFinding("sh -c 'git push <remote>'").embedded,true);
  assert.equal(approvalFinding("python -c 'print(\"shutil.rmtree(test)\")'"),undefined);
});

test('warnings are independent of both the six-line and 360-character preview limits',()=>{
  for (const prefix of ['echo ok\n'.repeat(7),'echo ' + 'x'.repeat(370)+' && ']) {
    const body=prefix+'rm -r <redacted>';
    const details=parse(body);
    assert.equal(shownPreview(body,false).includes('rm -r'),false);
    assert.equal(shownPreview(body,true),body);
    assert.equal(details.finding.snippet,'rm -r <redacted>');
    assert.equal(details.finding.line,prefix.includes('\n') ? 8 : 1);
    assert.equal(details.reason,'递归删除文件');
    assert.ok(details.destructive);
  }
  const callout=code.slice(code.indexOf('  approvalWarning('),code.indexOf('  approvalField('));
  assert.match(callout,/Text\(info\.finding\.snippet\)/);
  assert.doesNotMatch(callout,/previewExpanded|shownPreview/);
  assert.match(code,/if \(info\.reason\) \{\s*Scroll\(\) \{\s*this\.approvalWarning\(info\)/);
  assert.match(code,/this\.approvalAction\(d,true,true\)\s*this\.approvalAction\(d,false,true\)/);
  assert.match(code,/this\.approvalAction\(d,false,false\)\s*this\.approvalAction\(d,true,false\)/);
});

test('structured approvals preserve workspace, file, host, and verbatim warning content',()=>{
  const details=source=>approvalDetails('原始标题',source);
  const folder=details('工作区：Docs\n删除目标：old\n包含目录及其全部子项。仅允许本次执行。');
  assert.equal(folder.destructive,true);
  assert.equal(folder.workspace,'Docs');
  assert.equal(folder.target,'old');
  assert.equal(folder.warning,'包含目录及其全部子项。');
  assert.equal(folder.verbatimWarning,true);
  const file=details('Permanently delete the desktop file file.pdf. This bypasses Trash. Approval applies once.');
  assert.equal(file.warning,'This bypasses Trash.');
  assert.equal(file.target,'file.pdf');
  const trash=details('Move file.pdf to Trash once.');
  assert.equal(trash.target,'file.pdf');
  assert.equal(trash.reason,'移入废纸篓');
  const host=details('Codex requests access to api.example.\nAllowed once.');
  assert.equal(host.target,'api.example');
  assert.equal(host.text,'Allowed once.');
  assert.equal(details('显示工作区「project」的当前目录。').target,'project');
  const patch=details('仅本次允许放宽沙箱限制，应用以下文件补丁。\n/a.md\n\n*** Begin Patch\n*** Delete File: /a.md\n*** End Patch');
  assert.equal(patch.diff,true);
  assert.equal(patch.destructive,true);
  assert.equal(patch.sandboxNote,true);
  const sandbox=details('Allow the full command below to run once with relaxed sandbox restrictions in this directory.\n/work\n\nls');
  assert.equal(sandbox.reason,'放宽沙箱限制');
  assert.equal(sandbox.destructive,false);
  assert.equal(sandbox.target,'/work');
});

test('approval note only describes the matching unfinished input from this run',()=>{
  const input=(id,values)=>({type:'tool_input',toolCallId:id,text:JSON.stringify(values)});
  const session={messages:[
    {runId:'r',blocks:[input('pending',{path:'docs/example',description:'prepare report'})]},
    {runId:'r',blocks:[input('old',{path:'docs/example',description:'finished'}),
      input('result',{path:'docs/example',description:'output present'}),{type:'tool_output',toolCallId:'result'},
      input('other',{path:'docs/other',description:'wrong file'}),{type:'tool_input',text:'null'}]},
    {runId:'another',blocks:[input('past',{path:'docs/example',description:'other run'})]},
    {type:'reference',blocks:[input('ref',{path:'docs/example',description:'not loaded'})]}
  ],tools:[{toolCallId:'old',status:'succeeded'}]};
  const description='仅本次允许创建或覆盖以下文件。\ndocs/example\n\nbody';
  assert.equal(approvalDetails('',description,'r',session).note,'prepare report');
  assert.equal(approvalDetails('',description,'unknown',session).note,undefined);
  session.tools.push({toolCallId:'pending',status:'cancelled'});
  assert.equal(approvalDetails('',description,'r',session).note,undefined);
  assert.equal(en('智能体操作说明'),'What the agent is doing');
});

test('approval note uses the full normalized preview and prefers justification without falling back to unrelated tools',()=>{
  const session={messages:[{blocks:[{type:'tool_input',text:JSON.stringify({script:'demo\r\nexample',description:'fallback',justification:'explanation'})}]}]};
  assert.equal(approvalDetails('',summary('demo\nexample'),'r',session).note,'explanation');
  assert.equal(approvalDetails('',summary('demo'),'r',session).note,undefined);
  assert.equal(approvalDetails('','其他操作','r',session).note,undefined);
});
