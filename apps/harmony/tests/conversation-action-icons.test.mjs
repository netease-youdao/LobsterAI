import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const main = new URL('../entry/src/main/', import.meta.url);
const read = path => readFileSync(new URL(path, main), 'utf8');
const components = name => read('ets/components/' + name + '.ets');

test('desktop and cloud reply footers show the Android 14dp forward arrow on their share action', () => {
  for (const [name, action] of [['ConversationTimeline', 'footer'], ['CloudDetailContent', 'replyActions']]) {
    const builder = components(name).split('  ' + action + '(')[1].split('\n  }')[0];
    assert.match(builder, /Image\(\$r\('app\.media\.message_share_forward'\)\)\.width\(14\)\.height\(14\)\.matchTextDirection\(true\)/);
    assert.match(builder, /this\.copiedId[^\n]+app\.color\.cloud_accent/);
    assert.match(builder, /accessibilityText\([^\n]*'分享'/);
  }
  const svg = read('resources/base/media/message_share_forward.svg');
  assert.match(svg, /M13 4v4c-6\.575 1\.028 -9\.02 6\.788 -10 12c-\.037 \.206 5\.384 -5\.962 10 -6v4l8 -7l-8 -7/);
  assert.match(svg, /stroke-width="2"/);
});

test('document exports use the box-and-arrow share icon distinct from the message action', () => {
  for (const name of ['ConversationShare', 'ArtifactCard']) {
    assert.match(components(name), /app\.media\.device_share/);
    assert.doesNotMatch(components(name), /app\.media\.message_share_forward/);
  }
  const preview = components('ArtifactPreview');
  assert.match(preview,/shareButton\(\) \{\s*Image\(\$r\('app\.media\.device_share'\)/);
  assert.match(preview,/fileAction\('分享文件',\$r\('app\.media\.device_share'\),'share'\)/);
  assert.match(preview,/fileAction\('用其他 App 打开',\$r\('app\.media\.message_share_forward'\),'external'\)/);
  assert.equal(preview.match(/app\.media\.message_share_forward/g).length,1);
  assert.match(read('resources/base/media/device_share.svg'), /M12,16V3M8,7l4,-4 4,4/);
});

test('message attachments use the standalone file-type mark or the themed 16vp folder', () => {
  const component = components('MessageAttachmentLabel');
  assert.match(component, /ArtifactIcon\(\{file:this.file,iconSize:18,foldedOnly:true/);
  assert.match(component, /message_attachment_folder'\)\)\.width\(16\)\.height\(16\)/);
  const icons = components('ArtifactIcon');
  for (const theme of ['base','dark']) {
    for (const [,name] of icons.matchAll(/app\.media\.message_attachment_(\w+)/g)) {
      const glyph = read('resources/'+theme+'/media/message_attachment_'+name+'.svg');
      assert.match(glyph,/viewBox="0 0 28 28"/);
      assert.doesNotMatch(glyph,/<rect|<text/);
    }
    const folder = read('resources/'+theme+'/media/message_attachment_folder.svg');
    assert.ok(folder.includes(theme==='base' ? '#E5A93B' : '#F2B94B'));
  }
});

test('desktop and cloud choice rows use one vector check for either option shape', () => {
  for (const name of ['ConversationDecisions', 'CloudDetailContent']) {
    assert.match(components(name), /ConversationChoiceMark\(\{multiple:/);
  }
  const mark = components('ConversationChoiceMark');
  assert.match(mark, /app\.media\.device_check'\)\)\.width\(12\)\.height\(12\)/);
  assert.match(mark, /app\.color\.primary_action_text/);
});


test('activity rows resolve the same icon for normalized and server-classified tools', () => {
  const tool = components('ToolCallCard').split('export function ')[1].split('@Component')[0];
  const icon = runInNewContext(stripTypeScriptTypes('function ' + tool + '\nactivityToolIcon'), { $r: id => id });
  for (const [name, kind, expected] of [
    ['Read File', undefined, 'read'], ['vendor__Search_files', undefined, 'web'],
    ['other', 'subagent', 'agent'], ['other', 'diff', 'edit'], ['other', 'media', 'media'],
    ['other', 'todo', 'todo'], ['other', undefined, 'tool'],
  ]) assert.equal(icon(name, kind), 'app.media.activity_' + expected);
});

test('the edit-tool pencil fits the Android 34-unit viewport', () => {
  assert.match(read('resources/base/media/activity_edit.svg'), /viewBox="0 0 34 34"/);
});
