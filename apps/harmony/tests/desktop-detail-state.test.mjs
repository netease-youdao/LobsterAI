import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {emptyDetail,recoverDetail,detailControlNotice} from '../entry/src/main/ets/model/DesktopDetailState.ts';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

const online={name:'work',deviceId:'D',connectionStatus:'online',remoteEnabled:true,
  capabilities:['session.read','session.continue'],grant:{status:'active',permissions:['sessions:read','sessions:control']}};
const offline={...online,connectionStatus:'offline'};
const disabled={...offline,remoteEnabled:false};
const retired={...disabled,connectionBlockReason:'DEVICE_RETIRED'};
const ready={online:true,device:online,code:0,baseline:true,language:'en',status:'succeeded'};
const view=fields=>emptyDetail({...ready,...fields});

test('first read is centered until content, a baseline or an actionable error arrives',()=>{
  assert.equal(view({baseline:false}).kind,'loading');
  assert.equal(view({partial:true}).kind,'loading');
  assert.equal(view({reading:true,baseline:false,device:offline}).kind,'loading');
  assert.equal(view({}).kind,'empty');
  for(const fields of [{content:true},{expected:true},{online:false},{earlier:true},{error:true},{status:'waiting_approval'},
    {status:'reconciling'},{status:'failed'},{status:'running'},{status:'cancelled'},{status:'',label:'执行失败'}]){
    assert.equal(view(fields),undefined);
  }
});
test('device-specific states apply only to a missing initial snapshot, with rate limits taking precedence',()=>{
  for (const [device,kind] of [[offline,'offline'],[disabled,'disabled'],[retired,'retired']]){
    const initial={device,baseline:false,error:true};
    const notice=view(initial);
    assert.equal(notice.kind,kind);
    assert.equal(notice.deviceLabel,'work');
    assert.notEqual(interfaceText(notice.title,'en'),notice.title);
    assert.notEqual(interfaceText(notice.detail,'en'),notice.detail);
    for(const override of [{code:47009},{code:47011},{content:true},{online:false},{baseline:true},{expected:true}])
      assert.equal(view({...initial,...override}),undefined);
  }
  assert.equal(view({device:undefined,baseline:false,code:47001,name:'Offline computer'}).deviceLabel,'Offline computer');
  assert.equal(view({device:online,baseline:false,code:47001}).kind,'offline');
  assert.equal(view({device:offline,baseline:false,code:47001,error:true,online:false}),undefined);
});
test('device recovery never retries on stale permissions, a different computer or 429',()=>{
  for(const device of [offline,disabled,retired]) assert.equal(recoverDetail(device,online,0),true);
  for(const device of [offline,disabled,retired,undefined,{...online,deviceId:'B'},{...online,grant:undefined}])
    assert.equal(recoverDetail(offline,device,0),false);
  assert.equal(recoverDetail(online,online,47001),true);
  assert.equal(recoverDetail(offline,online,47011),false);
  assert.equal(recoverDetail(offline,online,47009),false);
  assert.equal(recoverDetail(online,online,0),false);
});
test('only idle, readable, connected desktops show the control instructions',()=>{
  const sync={...online,capabilities:['session.read']};
  assert.equal(detailControlNotice(sync,false,'succeeded'),'syncOnly');
  assert.equal(detailControlNotice(online,false,'succeeded'),'unavailable');
  for(const device of [disabled,offline,undefined,retired]) assert.equal(detailControlNotice(device,false,'succeeded'),'');
  for(const status of ['running','queued','waiting_user','cancelling']) assert.equal(detailControlNotice(sync,false,status),'');
  assert.equal(detailControlNotice(online,true,'succeeded'),'');
});

const source=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
const methods=source.slice(source.indexOf('  private detailPlaceholder()'),source.indexOf('  private desktopState()'));
function page(){
 const host=runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'\n}'),{emptyDetail,playTapFeedback(){}});
 return Object.assign(host,{language:'en',currentId:'x',pageVisible:true,inForeground:true,historyEpoch:2,pickerOnline:true,
   current:()=>({id:'x',deviceId:'D',messages:[]}),findDesktop:()=>offline,remoteIds:new Set(['x']),attachments:[],draft:'',
   showRemoteStop:()=>false,selectedDesktop:'B',reads:[],retrySnapshot(id){this.reads.push(id);},
   retryHomeDesktop(id){this.retryTarget=id;},desktopLock:()=>'',tr:s=>interfaceText(s,'en')});
}
test('manual recheck joins automatic recovery and rejects late responses across navigation',async()=>{
 for(const change of [{},{currentId:'z'},{historyEpoch:3},{pageVisible:false},{inForeground:false},{readingMessages:true},
     {pickerOnline:false},{liveControl:{session:'x'}}]){
    const state=page();
    state.refreshCatalog=async()=>{Object.assign(state,change);};
    await state.recheckDetail('x');
    assert.deepEqual(state.reads,Object.keys(change).length ? [] : ['x']);
 }
 const state=page();
 state.retryDetailDevice('x');
 assert.equal(state.retryTarget,'D');
 state.findDesktop=()=>retired;
 state.refreshCatalog=async()=>assert.fail('retired computer cannot retry');
 await state.recheckDetail('x');
});
test('draft and attachment editors stay accessible while a device is unavailable',()=>{
 const state=page();
 assert.equal(state.hideDesktopComposer(),true);
 assert.equal(state.offlineDetail(),false);
 state.draft='test';
 assert.equal(state.hideDesktopComposer(),false);
 assert.equal(state.offlineDetail(),true);
 state.draft='';state.attachments=[{}];
 assert.equal(state.hideDesktopComposer(),false);
 state.questionReplyFocused=true;
 assert.equal(state.hideDesktopComposer(),true);
 assert.equal(state.offlineDetail(),false);
});
test('composer uses the current custom agent name literally and prioritizes input locks',()=>{
 const state=page();
 state.composerAgentInfo=()=>({main:false,label:'QA $&'});
 assert.equal(state.desktopPlaceholder(),'Send a task to QA $&…');
 state.desktopLock=()=> 'offline';
 assert.equal(state.desktopPlaceholder(),'offline');
 state.desktopLock=()=>'';state.composerAgentInfo=()=>({main:true,label:'Primary'});
 assert.equal(state.desktopPlaceholder(),'分配一个任务或提问任何问题');
});
