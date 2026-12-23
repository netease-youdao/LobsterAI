import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { attachmentMenuLayout } from '../entry/src/main/ets/model/AttachmentMenuLayout.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../entry/src/main/ets/', import.meta.url));

test('bottom sheets specify their presentation and draw the themed edge on the sheet itself', () => {
  const failures = [];
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.ets')) continue;
    const source = readFileSync(join(root, file), 'utf8');
    for (const match of source.matchAll(/\.bindSheet\([^,{]+,\s*this\.(\w+)\(\),\s*\{([^}]*)/g)) {
      const sheet = file + ' / ' + match[1];
      const options = match[2];
      if (!/\bpreferType\s*:/.test(options)) failures.push(sheet + ' presentation');
      if (!/borderWidth:\s*0\.75\b/.test(options) || !options.includes("$r('app.color.sheet_border')")) {
        failures.push(sheet + ' border');
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('the theme picker intercepts taps and follows the trailing edge of its row', () => {
  const source = readFileSync(join(root, 'pages/Profile.ets'), 'utf8');
  const options = source.match(/\.bindPopup\(this\.themeMenuOpen,([\s\S]*?)onStateChange:/)?.[1];
  assert.ok(options);
  assert.match(options, /placement:\s*Placement.BottomRight/);
  assert.match(options, /targetSpace:\s*8\b/);
  assert.match(options, /mask:\s*true\b/);
});

const composer = readFileSync(join(root, 'components/HomeComposer.ets'), 'utf8');
const panel = composer.slice(composer.indexOf('struct AttachmentMenu {'));
const viewport = (width,height=800,x=0,y=0)=>({x,y,width,height});

test('all attachment menus align to the safe 720vp column, including split screen and large text',()=>{
  for (const [width,left] of [[360,16],[720,16],[760,36],[840,76],[1280,296]]) {
    const host=viewport(width);
    assert.deepEqual(attachmentMenuLayout(host,host,false),{left,bottom:14,width:252,maxHeight:786});
    assert.equal(attachmentMenuLayout(host,host,true).width,300);
  }
  assert.equal(attachmentMenuLayout(viewport(284),viewport(284),true).width,252);
  const host=viewport(1280,600),safe=viewport(1240,540,40,36);
  const full=attachmentMenuLayout(safe,host,false);
  const inset=attachmentMenuLayout(safe,safe,false);
  assert.deepEqual(full,{left:316,bottom:38,width:252,maxHeight:526});
  assert.equal(inset.left+safe.x,full.left);
  assert.equal(safe.y+safe.height-inset.bottom,host.height-full.bottom);
});

test('safe area geometry is stable through keyboard dismissal and recomputed after a fold',()=>{
  let width=1280;
  const main={getWindowProperties:()=>({windowRect:{width:width*2,height:1200}}),
    getWindowAvoidArea:type=>{
      assert.ok(['system','cutout','navigation'].includes(type));
      return {leftRect:{width:type==='cutout'?80:0},rightRect:{width:0},topRect:{height:type==='system'?72:0},
        bottomRect:{height:type==='navigation'?48:0}};
    }};
  const source=panel.slice(panel.indexOf('  private measureMenu('),panel.indexOf('  @StorageProp('));
  const menu=runInNewContext(stripTypeScriptTypes('new class {\n'+source+'}'),{attachmentMenuLayout,
    window:{AvoidAreaType:{TYPE_SYSTEM:'system',TYPE_CUTOUT:'cutout',TYPE_NAVIGATION_INDICATOR:'navigation'}}});
  Object.assign(menu,{getUIContext:()=>({px2vp:n=>n/2,getHostContext:()=>({windowStage:{getMainWindowSync:()=>main}})}),
    largeText:()=>false});
  menu.measureMenu();
  assert.deepEqual(menu.layout,{left:316,bottom:38,width:252,maxHeight:526});
  const area=()=>({globalPosition:{x:40,y:36},width:width-40,height:540});
  menu.measureMenu(area());
  assert.deepEqual(menu.layout,{left:276,bottom:14,width:252,maxHeight:526});
  width=400;menu.measureMenu(area());
  assert.deepEqual(menu.layout,{left:16,bottom:14,width:252,maxHeight:526});
});

test('one transparent attachment menu handles back, backdrop, interrupted or repeated choices',()=>{
  const shown=[],actions=[];
  class Dialog {
    constructor(options){this.options=options}
    open(){shown.push(this)}
    close(){this.closed=true;this.options.onWillDisappear()}
  }
  const extract=(start,end)=>composer.slice(composer.indexOf(start),composer.indexOf(end,composer.indexOf(start)));
  const src=extract('  private openAttachmentMenu()', '  private maximumHeight(')+
    extract('  private dismissVoice =','  private appContext(');
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+src+'}'),{
    CustomDialogController:Dialog,AttachmentMenu:b=>b,playTapFeedback(){},
    DialogAlignment:{Center:'center'},Color:{Transparent:'clear'},KeyboardAvoidMode:{NONE:'fixed'}});
  Object.assign(view,{mounted:true,attachmentEnabled:true,attachments:[],blurEditor(){actions.push('blur')},
    selectMedia:kind=>actions.push(kind),cancelVoice(){},toast:text=>actions.push(text)});
  view.openAttachmentMenu();view.openAttachmentMenu();
  assert.equal(shown.length,1);
  const first=shown[0].options;
  assert.equal(first.keyboardAvoidMode,'fixed');assert.equal(first.maskColor,'clear');
  assert.equal(first.openAnimation.duration,0);assert.equal(first.closeAnimation.duration,0);
  first.builder.dismiss();
  assert.equal(shown[0].closed,true);assert.equal(view.attachmentMenuOpen,false);
  view.openAttachmentMenu();
  first.onWillDisappear();first.builder.choose('相机');
  assert.equal(view.attachmentMenuOpen,true);
  shown[1].options.builder.choose('文件');shown[1].options.builder.choose('相机');
  assert.deepEqual(actions,['blur','blur','文件']);
  view.openAttachmentMenu();shown[2].close();
  assert.equal(view.attachmentMenuOpen,false);
  view.openAttachmentMenu();view.onAppBackground();
  assert.equal(shown[3].closed,true);
  view.openAttachmentMenu();view.dismissVoice();
  assert.equal(shown[4].closed,true);
  Object.assign(view,{cloudDetail:true,attachmentLimit:1,attachments:[{}]});
  view.openAttachmentMenu();
  assert.equal(shown.length,5);
  assert.equal(actions.at(-1),'附件数量或大小超过限制');
  assert.match(panel,/\.onClick\(\(\) => this\.dismiss\(\)\)/);
  assert.match(panel,/PanGesture.*\.onActionStart\(\(\) => this\.dismiss\(\)\)/);
  for (const choice of ['相机', '照片与视频', '文件']) assert.ok(panel.includes(`this.choice('${choice}',`));
});
