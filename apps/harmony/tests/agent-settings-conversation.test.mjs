import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

const source = name => readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8')
const logic = stripTypeScriptTypes(source('model/AgentSettingsConversation')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,'')+'\nsettingsConversation')
const receipt = (revision='r2',extra={}) => ({
  operationId:'o', commandId:'c', sessionId:'s', runId:'r', source:'conversation', type:'conversation_update',
  section:'identity', status:'applied',statusVersion:'4', updatedAt:'2026-11-18T01:00:00Z',
  result:{effect:'future_safe_boundary',revision}, ...extra
})

function setup() {
  const timers = new Map(), paths=[], changes=[]
  let ms=0,serial=0
  const state = {connection:{}, respond:()=>({items:[receipt()]})}
  const tracker=runInNewContext(logic,{
    desktopConnection:()=>state.connection,
    systemDateTime:{TimeType:{STARTUP:1},getUptime:()=>ms},
    setTimeout(fn,delay){ timers.set(++serial,{fn,delay}); return serial },
    clearTimeout(id){timers.delete(id)},
    settingsRequest:conn=>async (path,body)=>{
      assert.equal(conn,state.connection)
      assert.equal(body,undefined)
      paths.push(path)
      return JSON.stringify(await state.respond(path))
    }
  })
  tracker.subscribe((device,agent,values)=>changes.push([device,agent,Object.fromEntries(values)]))
  const tick=async()=>{
    const [id,{fn,delay}]=timers.entries().next().value
    timers.delete(id)
    ms+=delay
    await fn()
  }
  tracker.begin('d','main')
  tracker.submitted('d','main','','c')
  return {tracker,state,timers,paths,changes,tick}
}

test('new conversation waits for its own receipt and stops after its matching agent run ends',async()=>{
  const {tracker,timers,paths,changes,tick}=setup()
  tracker.observe('other','s','r','applied')
  tracker.observe('c','s','r','applied','other')
  await tick()
  assert.deepEqual(paths,[])
  tracker.observe('c','s','r','applied','main')
  tracker.observeRun('d','s','r','succeeded','other')
  await tick()
  assert.equal(timers.size,1)
  tracker.observeRun('d','s','r','succeeded')
  await tick()
  assert.equal(timers.size,0)
  assert.deepEqual(changes,[['d','main',{identity:'r2'}]])
})

test('configuration reads follow encoded cursors and keep applied evidence across stale and empty pages',async()=>{
  const {tracker,state,paths,changes,tick}=setup()
  tracker.observe('c','s','r')
  state.respond=path=>path.includes('&cursor=')?{items:[
    receipt('r3',{operationId:'o2',statusVersion:'9223372036854775806',updatedAt:'2026-11-18T01:00:00.000001Z'}),
    receipt('m1',{operationId:'o3',section:'memory'})
  ]}:{items:[receipt()],nextCursor:'a +/'}
  await tick()
  const path='/api/remote/v1/devices/d/agents/main/conversation-changes?commandId=c&limit=20'
  assert.deepEqual(paths,[path,path+'&cursor=a%20%2B%2F'])
  state.respond=()=>({items:[receipt('old',{operationId:'o2',statusVersion:'9223372036854775805'})]})
  await tick()
  state.respond=()=>({items:[]})
  await tick()
  assert.deepEqual(changes,[['d','main',{identity:'r3',memory:'m1'}]])
})

test('foreign receipts, invalid effects and looping cursors cannot partially invalidate previews',async()=>{
  for(const last of [{items:[receipt('bad',{commandId:'x'})]},{items:[receipt('bad',{runId:'x'})]},
    {items:[receipt('bad',{result:{effect:'other'}})]},{items:[],nextCursor:'loop'}]){
    const {tracker,state,paths,changes,timers,tick}=setup()
    tracker.observe('c','s','r')
    state.respond=path=>path.includes('&cursor=')?last:{items:[receipt()],nextCursor:'loop'}
    await tick()
    assert.equal(paths.length,2)
    assert.equal(timers.size,0)
    assert.deepEqual(changes,[])
  }
})

test('late reads cannot publish after backgrounding, a session switch or a new connection',async()=>{
  for(const mode of ['background','session','account']){
    const {tracker,state,paths,changes,timers,tick}=setup()
    tracker.observe('c','s','r')
    const inflight=tick()
    if(mode==='background') tracker.setForeground(false)
    if(mode==='session') tracker.navigate('d','main','new')
    if(mode==='account') state.connection={}
    await inflight
    assert.equal(paths.length,1)
    assert.deepEqual(changes,[])
    assert.equal(timers.size,0)
    if(mode==='background'){
      tracker.setForeground(true)
      await tick()
      assert.equal(changes.length,1)
    }
  }
})

test('polling is bounded for pending changes and skips expired commands',async()=>{
  const {tracker,state,paths,changes,timers,tick}=setup()
  tracker.observe('c','s','r')
  state.respond=()=>({items:[receipt('rev',{status:'pending'})]})
  for(let i=0;i<20;i++) await tick()
  assert.equal(paths.length,20)
  assert.deepEqual(changes,[])
  assert.equal(timers.size,0)
  const expired=setup()
  expired.tracker.observe('c','s','r','expired')
  await expired.tick()
  assert.equal(expired.paths.length,0)
  assert.equal(expired.timers.size,0)
})

test('settings screen invalidates affected previews and pending reads only once per revision',()=>{
  const page=source('pages/AgentSettings')
  const methods=page.slice(page.indexOf('  private revisions ='),page.indexOf('  private pageActive:'))
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'\n}'),{
    settingsSections:['identity','model','collaboration','memory','userProfile']
  })
  const snapshot={data:{revision:'r1'}}
  const calls=[]
  Object.assign(view,{params:{device:'d',agent:'main'},section:-1,snapshot,
    reads:new Map([['identity',true],['model',true]]),
    previews:['identity','model','memory'].map(section=>({section,snapshot})),
    pageCurrent:()=>true,open:i=>calls.push(i),beginPrefetch:()=>calls.push('preview')})
  const change=revision=>view.conversationChanged('d','main',new Map([['identity',revision],['memory','r1']]))
  change('r2')
  change('r2')
  assert.deepEqual(view.previews.map(row=>row.section),['model','memory'])
  assert.deepEqual([...view.reads.keys()],['model'])
  view.section=0
  change('r3')
  change('r3')
  assert.deepEqual(calls,['preview',0])
})

test('a failed change read keeps prior evidence and a later refresh recovers without re-submitting',async()=>{
  const {tracker,state,timers,paths,changes,tick}=setup()
  tracker.observe('c','s','r')
  await tick()
  state.respond=()=>{throw new Error('offline')}
  await tick()
  assert.equal(timers.size,0)
  assert.deepEqual(changes,[['d','main',{identity:'r2'}]])
  state.respond=()=>({items:[receipt('r3',{statusVersion:'5'})]})
  tracker.refresh()
  await tick()
  assert.equal(paths.length,3)
  assert.deepEqual(changes.at(-1),['d','main',{identity:'r3'}])
})

test('completed runs with no configuration change leave previews alone and stop polling',async()=>{
  const {tracker,state,timers,changes,tick}=setup()
  tracker.observe('c','s','r')
  tracker.observeRun('d','s','r','succeeded')
  state.respond=()=>({items:[],nextCursor:null})
  await tick()
  assert.equal(timers.size,0)
  assert.deepEqual(changes,[])
})
