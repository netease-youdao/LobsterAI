import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

// Exercise the real UI facade with an in-memory sink and no platform or network APIs.
const source=readFileSync(new URL('../../entry/src/main/ets/model/AppAnalytics.ts',import.meta.url),'utf8')
  .replace(/^import type .*;$/gm,'').replace(/^export /gm,'');
const AppAnalytics=runInNewContext(stripTypeScriptTypes(source,{mode:'transform'})+'\nAppAnalytics');

export function recordingAnalytics() {
  const events=[];
  const client=new AppAnalytics();
  client.install({
    allowed:()=>true,id:randomUUID,elapsed:()=>0,fields:()=>({}),select(){},refresh(){},pause(){},invalidate(){}
  },{
    configure(){},close(){},
    track({action,fields}){ events.push({action,fields:{...fields}}); }
  });
  client.active(true);
  return Object.assign(client,{events});
}

// Unrelated component tests have no installation or event sink.
export const analytics=new AppAnalytics();
