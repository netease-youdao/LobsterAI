import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = name => readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise,resolve};
}

// Load the actual view methods without the ArkUI builder syntax.
function actions(file, names, globals = {}) {
  const code = source('components/'+file).split('\n');
  const methods = names.flatMap(name => {
    const idx = code.findIndex(line => new RegExp('^  (private )?(async )?'+name+'\\(').test(line));
    assert.ok(idx >= 0,'missing method '+name);
    let end = idx;
    if (!code[idx].endsWith('}')) {
      end = code.indexOf('  }',idx+1);
      assert.ok(end > idx,'missing closing brace for '+name);
    }
    return code.slice(idx,end+1);
  });
  return runInNewContext(stripTypeScriptTypes('new class {\n'+methods.join('\n')+'\n}'),{analytics,...globals});
}

function colors(theme) {
  const file = new URL('../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url);
  return new Map(JSON.parse(readFileSync(file)).color.map(({name,value}) =>
    ['app.color.'+name,Number.parseInt(value.length===7 ? 'ff'+value.slice(1) : value.slice(1),16)]));
}

test('share cover follows window insets, theme resources and restores the owning conversation on dismissal',async () => {
  const $r = id => ({id});
  const barsCode = 'type BarPaint ='+source('model/AppTheme').split('type BarPaint =')[1].replaceAll('export ','');
  const bars = runInNewContext(stripTypeScriptTypes(barsCode)+'\n;({SystemBarLayer,bindThemeWindow,updateSystemBars,releaseThemeWindow})',{$r});
  const reads = deferred();
  const insets=(top=0,bottom=0,left=0,right=0)=>({
    topRect:{height:top},bottomRect:{height:bottom},leftRect:{width:left},rightRect:{width:right}
  });
  const window = {getLastWindow:() => reads.promise,
    AvoidAreaType:{TYPE_SYSTEM:0,TYPE_CUTOUT:1,TYPE_NAVIGATION_INDICATOR:4}};
  let theme = colors('base');
  const ctx = {resourceManager:{getColorSync:id=>theme.get(id)}};
  let frame, handler;
  const native = {
    getWindowAvoidArea:type=>type===0?insets(96):type===1?insets(0,0,36):insets(0,54),
    on:(name,fn)=>{ assert.equal(name,'avoidAreaChange'); handler=fn; },
    off:(name,fn)=>{ assert.equal(name,'avoidAreaChange');assert.equal(fn,handler);handler=undefined; },
    setWindowBackgroundColor:()=>{},
    setWindowSystemBarProperties:async props=>{frame=props;}
  };
  const viewCode = source('components/ConversationShare').slice(source('components/ConversationShare').indexOf('interface RenderRow'))
    .split('  @Builder')[0].replace('@Component','').replace('export struct','class')
    .replace(/@(StorageProp|Prop|Watch|State)(\('[^']*'\))?\s*/g,'');
  const log=recordingAnalytics();
  const Share = runInNewContext(stripTypeScriptTypes(viewCode+'\n}')+'\nConversationShare',{analytics:log,
    $r,SystemBarLayer:bars.SystemBarLayer,AppStorage:{get:()=>undefined},
    window,webview:{WebviewController:class {}}
  });
  const view = new Share(), underneath = new bars.SystemBarLayer();
  const session = actions('../pages/Index',['pageCanvas','syncShellBars'],{$r});
  Object.assign(session,{shellBars:underneath,host:()=>ctx,pageVisible:true,homeCloud:[]});
  view.getUIContext=()=>({getHostContext:()=>ctx,px2vp:px=>px/3});
  bars.bindThemeWindow(native,ctx);
  session.syncShellBars();
  view.desktopPreviews=true;
  view.aboutToAppear(); reads.resolve(native); await tick();
  assert.deepEqual(log.events.map(({action,fields})=>[action,fields.page,fields.entry]),
    [['navigation','conversation_share','conversation']]);
  assert.equal(view.safeTop,32);
  assert.equal(frame.statusBarColor,'#ffffff');
  assert.equal(frame.navigationBarColor,'#ffffff');
  assert.equal(frame.navigationBarContentColor,'#141720');
  assert.equal(typeof handler,'function','observe subsequent window insets');
  Object.assign(view,{windowWidth:800,windowHeight:600,coverWidth:800,coverHeight:600});
  assert.deepEqual({...view.coverPadding()},{top:32,bottom:18,left:12,right:0});
  Object.assign(view,{coverLeft:12,coverTop:32,coverWidth:788,coverHeight:550});
  assert.deepEqual({...view.coverPadding()},{top:0,bottom:0,left:0,right:0});
  handler({type:0,area:insets(0)});
  assert.equal(view.safeTop,0);
  handler({type:3,area:{topRect:{height:999}}});
  assert.equal(view.safeTop,0);
  handler({type:0,area:insets(72)});
  assert.equal(view.safeTop,24);
  theme=colors('dark'); bars.updateSystemBars(ctx); await tick();
  // Index hides its own layer on page hide and registers it again on page show.
  underneath.hide(); session.syncShellBars(); await tick();
  for (const phase of ['select','generate','preview']) {
    view.phase=phase;
    assert.equal(frame.statusBarColor,'#0b0c10');
    assert.equal(frame.navigationBarColor,'#0b0c10');
    assert.equal(frame.statusBarContentColor,'#f1f3f8');
  }
  view.back();
  assert.equal(view.phase,'select');
  assert.equal(frame.statusBarColor,'#0b0c10');
  view.close=()=>view.aboutToDisappear(); view.back(); await tick();
  assert.equal(handler,undefined);
  assert.equal(frame.statusBarColor,'#0b0c10');
  assert.equal(frame.navigationBarColor,'#0b0c10');
  assert.equal(frame.navigationBarContentColor,'#f1f3f8');
  const late = deferred(); window.getLastWindow=()=>late.promise;
  view.aboutToAppear();view.aboutToDisappear();late.resolve(native);await tick();
  assert.equal(handler,undefined,'a dismissed cover must never subscribe late');
  assert.equal(frame.statusBarColor,'#0b0c10');
  const cloud = actions('CloudDetailContent',['hostVisibilityChanged'],{$r});
  Object.assign(cloud,{pageBars:new bars.SystemBarLayer(),host:()=>ctx,hostVisible:true,load:()=>{}});
  cloud.hostVisibilityChanged();
  view.desktopPreviews=false;
  view.aboutToAppear();await tick();
  assert.equal(frame.statusBarColor,'#0b0c10');
  assert.equal(log.events.at(-1).fields.entry,'cloud_conversation');
  view.aboutToDisappear();await tick();
  assert.equal(frame.statusBarColor,'#0b0c10');
  assert.equal(frame.navigationBarColor,'#0b0c10');
  cloud.pageBars.hide();await tick();
  assert.equal(frame.statusBarColor,'#0b0c10');
  // An embedded cloud page must leave the two-tone drawer visible behind both bars.
  session.drawingDrawer=true;
  session.syncShellBars();
  cloud.onMenu=()=>{};
  cloud.hostVisibilityChanged();await tick();
  assert.equal(frame.statusBarColor,'#00000000');
  assert.equal(frame.navigationBarColor,'#00000000');
  bars.releaseThemeWindow();
});

test('a desktop attachment finishing after a share click cannot cover the share or reopen on return',async () => {
  const pending=deferred(), file={assetId:'asset',name:'file.txt',mimeType:'text/plain'};
  const host=actions('ConversationTimeline',['chooseShare','openInput','inputKey','beginFilePresentation'],{
    selectedFor:()=>['answer'],inputFileEnabled:()=>true
  });
  Object.assign(host,{sessionId:'s',inputEpoch:0,inputErrors:[],candidates:()=>[{}],
    messages:[{messageId:'m',blocks:[file]}],loadInput:()=>pending.promise});
  const opening=host.openInput('m',file);
  host.chooseShare('answer');assert.equal(host.sharing,true);
  host.sharing=false;pending.resolve('/file.txt');await opening;
  assert.ok(!host.inputOpen);
  assert.equal(host.inputBusy,'');
});

test('a pending artifact card finishes its transfer without presenting a stale preview',async () => {
  const pending=deferred(), loading=deferred(), changes=[];
  const host=actions('ConversationTimeline',['chooseShare','beginFilePresentation'],{selectedFor:()=>['answer']});
  Object.assign(host,{inputEpoch:0,candidates:()=>[{}]});
  const card=actions('ArtifactCard',['request'],{playTapFeedback(){},businessFormsConnection:()=>undefined,feedbackDiagnostics:{record(){}},representation:f=>f,exportUnavailable:()=>false});
  Object.assign(card,{generation:0,readable:()=>true,file:{},transferChanged:active=>changes.push(active),
    beginPresentation:()=>host.beginFilePresentation(),loader:()=>{ loading.resolve(); return pending.promise; }});
  const opening=card.request('preview');
  await loading.promise;
  host.chooseShare('answer');
  host.sharing=false;
  pending.resolve('/artifact.pdf');await opening;
  assert.ok(!card.open);
  assert.equal(card.busy,false);
  assert.deepEqual(changes,[true,false]);
});

test('cloud file link and share metadata finishing out of order honor the latest navigation',async () => {
  const conn={owner:'one',origin:'origin'};
  const host=actions('CloudDetailContent',['showShare','openLinkedFile','beginFilePresentation'],{
    businessFormsConnection:()=>conn,selectedFor:()=>['answer'],cloudLinkedFile:()=>({}),cloudFileArtifact:()=>({})
  });
  const link=deferred();
  Object.assign(host,{task:{...conn,id:'s'},epoch:1,linkGeneration:0,detail:{messages:[],artifacts:[]},
    access:{},fileScope:()=>()=>true,currentShareRows:()=>[{}],getUIContext:()=>({getPromptAction:()=>({showToast:()=>{}})}),
    loadCloudFile:()=>link.promise,conversationFile:()=>({})});
  const pending=host.openLinkedFile({files:[]},'file.txt');
  await host.showShare('answer'); assert.equal(host.sharing,true);
  host.sharing=false;link.resolve('/file.txt');await pending;
  assert.ok(!host.linkedOpen);
  const metadata=deferred();
  host.detail.messages=[{assets:[{}]}]; host.access.inputAttachmentHistory=true;
  host.readOriginals=()=>metadata.promise;
  const share=host.showShare('answer');
  await host.openLinkedFile({files:[]},'another.txt');
  assert.equal(host.linkedOpen,true);
  metadata.resolve();await share;
  assert.equal(host.sharing,false);
});

test('share, photo and file covers keep a native root so ArkUI does not dispose the child on mount', () => {
  for (const [component, screens] of [
    ['ConversationTimeline', ['shareScreen', 'inputViewer', 'photoViewer']],
    ['CloudDetailContent', ['shareScreen', 'linkedViewer']],
    ['ArtifactCard', ['viewer']],
    ['RemoteChatImage', ['viewer']]
  ]) {
    const file = source('components/' + component);
    for (const name of screens) {
      const body = file.split('  ' + name + '() {')[1]?.split('\n  }')[0];
      assert.match(body, /^\s*Stack\(\) \{/, component + '.' + name);
    }
  }
});
