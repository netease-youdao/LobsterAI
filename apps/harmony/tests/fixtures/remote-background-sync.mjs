import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {interfaceText} from '../../entry/src/main/ets/model/InterfaceText.ts';

const source=readFileSync(new URL('../../entry/src/main/ets/model/RemoteBackgroundSync.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace('export class','class');
const body=stripTypeScriptTypes(source)+'\nRemoteBackgroundSync';

export function backgroundHarness(){
  const state={now:0,budget:180000,requests:0,cancelled:[],timers:new Map(),streams:[],published:[],removed:[],enabled:false};
  let id=0;
  const RemoteBackgroundSync=runInNewContext(body,{
    interfaceText,systemDateTime:{TimeType:{STARTUP:0},getUptime:()=>state.now},
    backgroundTaskManager:{
      requestSuspendDelay:(_,expire)=>{if(state.denied) throw Error('no quota');state.expire=expire;return {requestId:++state.requests,actualDelayTime:state.budget}},
      cancelSuspendDelay:id=>state.cancelled.push(id)
    },
    setTimeout:(fn,ms)=>{state.timers.set(++id,{fn,ms});return id},clearTimeout:id=>state.timers.delete(id),
    RemoteDesktopStream:class {
      constructor(hint){this.hint=hint}
      start(){state.streams.push(this)}
      stop(){this.closed=true}
    },
    util:{generateRandomUUID:()=>String(++id)},
    commonEventManager:{
      createSubscriber:async options=>(state.subscription=options),
      subscribe:(sub,handler)=>sub.send=handler,unsubscribe:sub=>sub.closed=true
    },
    wantAgent:{OperationType:{SEND_COMMON_EVENT:4,START_ABILITY:1},WantAgentFlags:{CONSTANT_FLAG:1},getWantAgent:async v=>v},
    notificationManager:{
      isNotificationEnabled:async()=>state.enabled,ContentType:{NOTIFICATION_CONTENT_BASIC_TEXT:1},SlotType:{CONTENT_INFORMATION:3},
      publish:async request=>{await state.delay;state.published.push(request)},cancel:async(...args)=>state.removed.push(args)
    }
  });
  const tick=ms=>{
    const [key,timer]=[...state.timers].find(([,timer])=>timer.ms===ms);
    state.timers.delete(key);
    state.now+=ms;
    return timer.fn();
  };
  return {RemoteBackgroundSync,state,tick};
}
