import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {CloudReadFailure,cloudOperationMessage} from '../entry/src/main/ets/model/CloudFailure.ts';
import {CloudTaskPages} from '../entry/src/main/ets/model/CloudTasks.ts';
import {blockingSearchError} from '../entry/src/main/ets/model/TaskSearch.ts';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

const file=name=>readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');
function section(name,start,end){
  const code=file(name),a=code.indexOf(start),b=code.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,name+' '+start);
  return code.slice(a,b);
}
function screen(code,hooks={}){
  return runInNewContext(stripTypeScriptTypes('new class {\n'+code+'\n}'),{analytics,CloudReadFailure,cloudOperationMessage,...hooks});
}

test('cloud history and detail use shared initial, paginated and inline actions in both themes',()=>{
  const history=file('CloudHistoryList'),detail=file('CloudDetailContent'),read=file('ReadStateContent');
  for(const page of [history,detail]){
    assert.match(page,/ReadStateContent\(\{title:this\.tr\('暂时无法加载/);
    assert.doesNotMatch(page,/Button\(this\.tr\('(?:原始附件读取失败|加载失败，点击重试)/);
  }
  assert.match(history,/ReadStateContent\(\{icon:\$r\('app.media.drawer_messages'\)/);
  assert.match(history,/ReadRetryRow\(\{label:this\.tr\('加载失败，点击重试'\)/);
  assert.match(detail,/this\.inlineRetry\(this\.readFailureMessage\(\).*this\.load\(this\.retryOlder\)/);
  assert.match(detail,/cloud-attachments-retry-.*this\.revealOriginals\(m\)/);
  for(const key of ['device_error_icon_surface','primary_action_surface','primary_action_text','history_active','history_neutral']){
    assert.ok(read.includes('app.color.'+key));
    const palettes=['base','dark'].map(theme=>JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url),'utf8')).color.find(entry=>entry.name===key)?.value);
    assert.ok(palettes.every(Boolean));assert.notEqual(...palettes);
  }
});

test('a failed cloud page retries its own cursor, while an expired cursor restarts history without dropping cached rows',async()=>{
  for(const status of [503,410]){
    const calls=[],conn={},replies=[{items:[{id:'one'}],nextCursor:'more'},new CloudReadFailure(status),{items:[{id:'two'}]}];
    const state=screen(section('CloudHistoryList','  private async load(','  private open('),{
      businessFormsConnection:()=>conn,cloudRead:()=>async path=>{
        calls.push(path);
        const reply=replies.shift();
        if(reply instanceof Error)throw reply;
        return JSON.stringify(reply);
      }
    });
    Object.assign(state,{live:true,activity:{watch(){}},access:{environment:'test'},pages:new CloudTaskPages()});
    await state.load(false);
    assert.equal(state.more,true);
    await state.load(true);
    assert.equal(state.failed,true);assert.equal(state.rows[0].id,'one');
    await Promise.all([state.load(state.retryMore),state.load(state.retryMore)]);
    assert.equal(state.failed,false);assert.equal(state.busy,false);
    assert.deepEqual(calls,['tasks','tasks?cursor=more',status===410?'tasks':'tasks?cursor=more']);
    assert.deepEqual(state.rows.map(r=>r.id),status===410?['two']:['one','two']);
  }
});

test('search empty state retries only visible failed sources and respects composition and busy guards',()=>{
  const state=screen(section('TaskSearch','  private showsCloud()','  private rows()')+
    section('TaskSearch','  private retryCloud()','  @State failed:'),{blockingSearchError});
  const calls=[];
  Object.assign(state,{scope:'全部',hasDesktop:true,cloudAvailable:true,cloudFailed:true,failed:true,failedMore:true,
    runSearch:()=>calls.push('desktop'),discover:()=>calls.push('discover'),loadCloud:more=>calls.push('cloud:'+more),
    field:{stopEditing:()=>calls.push('blur')}});
  for(const guard of ['composing','loading','cloudBusy']){
    state[guard]=true;state.retrySearch();state[guard]=false;
  }
  assert.deepEqual(calls,[]);
  state.retrySearch();assert.deepEqual(calls.splice(0),['blur','discover','desktop']);
  state.failed=false;
  state.retrySearch();assert.deepEqual(calls,[]);
  state.scope='云端';state.access={};state.retrySearch();
  assert.deepEqual(calls.splice(0),['blur','cloud:true']);
  state.scope='电脑';state.failed=true;state.retrySearch();
  assert.deepEqual(calls,['blur','desktop']);
});

test('detail failure state distinguishes service rejection, throttling and network problems',()=>{
  const state=screen(section('CloudDetailContent','  private readFailureMessage()','  @State more:'));
  state.tr=text=>text;
  for(const [err,text] of [[new CloudReadFailure(403),'当前账号无法访问这项云端服务'],
    [new CloudReadFailure(429),'操作过于频繁，请稍后重试'],[new CloudReadFailure(503),'云端服务暂不可用，请稍后重试'],
    [{code:2300006},'网络连接失败，请检查网络'],[{code:2300028},'请求超时，请稍后重试']]){
    state.readError=err;
    assert.equal(state.readFailureMessage(),text);
    assert.notEqual(interfaceText(text,'en'),text);
  }
  state.offline=true;
  assert.equal(state.readFailureMessage(),'网络连接失败，请检查网络');
});

test('attachment retry reports one failed row and clears only that row on a successful retry',async()=>{
  const state=screen(section('CloudDetailContent','  private async revealOriginals(','  private conversationFile('));
  let attempts=0;
  Object.assign(state,{fileScope:()=>()=>true,attachmentKey:m=>m.id,attachmentLoading:[],attachmentFailures:new Map([['old','error']]),
    readOriginals:async()=>{if(++attempts===1)throw new CloudReadFailure(403);}});
  await state.revealOriginals({id:'new'});
  assert.equal(state.attachmentFailures.get('new'),'当前账号无法访问这项云端服务');
  await Promise.all([state.revealOriginals({id:'new'}),state.revealOriginals({id:'new'})]);
  assert.equal(attempts,2);assert.equal(state.attachmentFailures.has('new'),false);
  assert.equal(state.attachmentFailures.get('old'),'error');
});

test('tool content retry suppresses duplicate taps and ignores a response from a dismissed view',async()=>{
  const state=screen(section('CloudToolContent','  private async load():','  build()'));
  const pending=[];
  Object.assign(state,{read:()=>new Promise(resolve=>pending.push(resolve)),epoch:0,busy:false,failed:true,full:true});
  const first=state.load();
  await state.load();
  assert.equal(pending.length,1);
  state.aboutToDisappear();state.aboutToAppear();
  assert.equal(pending.length,2);
  pending[0]('old');
  await first;
  assert.equal(state.busy,true);assert.notEqual(state.value,'old');
  pending[1]('current');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.value,'current');assert.equal(state.busy,false);assert.equal(state.failed,false);
});

test('image retry is disabled while offline, busy or backgrounded and model empty states include their Android icons',()=>{
  const image=screen(section('CloudImagePanel','  private canRetryQuery()','  @Builder'));
  for(const [online,foreground,busy] of [[true,true,false],[false,true,false],[true,false,false],[true,true,true]]){
    Object.assign(image,{online,foreground,busy});
    assert.equal(image.canRetryQuery(),online && foreground && !busy);
  }
  const sheet=section('CloudModelSheet','          if (this.busy && !this.rows.length)','          ForEach(this.pricedRows()');
  for(const icon of ['cloud_reply_model','reply_alert_circle','drawer_search'])assert.ok(sheet.includes('app.media.'+icon));
  assert.equal(sheet.match(/backgroundColor\(Color.Transparent\)/g).length,2);
  assert.match(file('CloudImagePanel'),/\.enabled\(this\.canRetryQuery\(\)\)\.onClick\(\(\) => this\.query\(\)\)/);
});

test('drawer recovers an offline discovery, retains a good paging cursor after refresh failure and retires an expired one',async()=>{
  const conn={owner:'member',origin:'test',headers:{}};
  const calls=[],watches=[];
  const replies=[
    new Error('offline'),{environment:'test',activity:true,activityNotifications:true},
    {items:[{id:'a'}],nextCursor:'b'},new CloudReadFailure(503),new CloudReadFailure(410),{items:[{id:'new'}]}
  ];
  const state=screen(section('SessionDrawer','  private current():boolean','  private startCloud()'),{
    businessFormsConnection:()=>conn,sameBusinessLogin:(a,b)=>a===b,cloudAccess:JSON.parse,cloudRead:()=>async path=>{
      calls.push(path);
      const reply=replies.shift();
      if(reply instanceof Error)throw reply;
      return JSON.stringify(reply);
    }
  });
  Object.assign(state,{visible:true,active:true,scope:1,source:conn,
    pages:new CloudTaskPages(),rebuild(){},activity:{watch(_,caps,busy,refresh){watches.push({caps,busy,refresh});}}});
  await state.load(false);
  assert.equal(state.failed,true);
  assert.equal(watches[0].caps,undefined);
  assert.equal(watches[0].busy(),false);
  await watches[0].refresh(()=>true);
  assert.equal(watches[1].caps.activityNotifications,true);
  assert.equal(state.failed,false);
  assert.equal(state.cloudRows[0].id,'a');
  await state.load(false);
  assert.equal(state.failed,true);
  assert.equal(state.more,true);
  assert.equal(state.pages.cursor,'b');
  await state.load(true);
  assert.equal(state.retryMore,false);
  assert.equal(state.more,false);
  assert.equal(state.pages.cursor,'');
  await state.load(state.retryMore);
  assert.equal(state.failed,false);
  assert.equal(state.cloudRows[0].id,'new');
  assert.deepEqual(calls,['capabilities','capabilities','task-activity','task-activity','task-activity?cursor=b','task-activity']);
});

test('returning from the drawer keeps the declined image status until the current task can be read',async()=>{
  const {readImageOperations,pendingImageOperation,imageStatus}=await import('../entry/src/main/ets/model/CloudImageOperation.ts');
  const declined={operationId:'op',version:'3',state:'declined',deliveryStatus:'none'};
  const conn={owner:'owner',origin:'origin',headers:{}};
  const reads=[];
  const host=screen(section('CloudDetailContent','  private imagePanelReady()', '  private async readOriginals('),{
    businessFormsConnection:()=>conn,sameBusinessLogin:(a,b)=>a===b,cloudRead:()=>async path=>{
      reads.push(path);
      if (host.next) return host.next;
      return JSON.stringify({items:[declined]});
    }
  });
  Object.assign(host,{visible:true,hostVisible:true,activeWindow:true,taskId:'t',
    task:{id:'t',owner:'owner',origin:'origin',environment:'env'}});
  const panel=screen(section('CloudImagePanel','  private resume()', '  private largeText('),{
    readImageOperations,pendingImageOperation,clearTimeout(){},setTimeout(){throw Error('unexpected polling')}
  });
  Object.assign(panel,{items:[declined],loaded:true,busy:false,foreground:true,online:true,mounted:true,
    generation:1,failed:false,error:'',runId:'run',read:path=>host.imageRequest(path)});
  assert.equal(host.imagePanelReady(),false);
  await panel.query();
  assert.deepEqual(reads,[]);
  assert.equal(panel.failed,false);
  assert.equal(panel.error,'');
  assert.equal(imageStatus(panel.items[0]),'已拒绝');

  host.access={environment:'env'};
  assert.equal(host.imagePanelReady(),true);
  const stale=Promise.withResolvers();
  host.next=stale.promise;
  const beforeDrawer=panel.query();
  host.hostVisible=false;
  stale.reject(new CloudReadFailure(503));
  await beforeDrawer;
  assert.equal(panel.failed,false);
  assert.equal(panel.error,'');
  host.hostVisible=true;
  host.next=Promise.reject(new CloudReadFailure(503));
  await panel.query();
  assert.equal(panel.failed,true);
  assert.equal(panel.error,'云端服务暂不可用，请稍后重试');
  host.next=undefined;
  await panel.query();
  assert.equal(panel.error,'');
  assert.equal(panel.failed,false);
  assert.equal(imageStatus(panel.items[0]),'已拒绝');
  assert.deepEqual(reads,Array(3).fill('runs/run/media-operations'));
});
