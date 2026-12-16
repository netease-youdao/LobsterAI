import { analytics, AnalyticsOperation } from './AppAnalytics';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { resolveFollowTurn } from './CloudFollowTurn';
import { CloudReadFailure,turnRejected } from './CloudFailure';
import { AnswerJournal,CloudCommandIntent,sendCloudCommand } from './CloudQuestions';

export const activeCloudWrites = new Set<string>();
export function cloudCommandJournal(context:common.UIAbilityContext,key:string):AnswerJournal {
      const prefs = preferences.getPreferencesSync(context,{name:'cloud_commands'});
      return {
        get:():string => prefs.getSync(key,'') as string,
        set:async (value:string):Promise<void> => {
          if (value && cloudTurnJournal(context,key).get()) throw new Error('上一条消息正在确认，请稍后重试');
          if (value) prefs.putSync(key,value); else prefs.deleteSync(key);
          await prefs.flush();
        }
      };
  }

// Turn bodies can exceed the size of a Preferences string. Commit the complete request before sending.
export function cloudTurnJournal(context:common.UIAbilityContext,key:string):AnswerJournal {
  const hash = cryptoFramework.createMd('SHA256');
  hash.updateSync({data:new util.TextEncoder().encodeInto(key)});
  const name = Array.from<number>(hash.digestSync().data).map((n:number) => n.toString(16).padStart(2,'0')).join('');
  const path = context.filesDir+'/cloud-turn-'+name;
  return {
    get:():string => fs.accessSync(path) ? fs.readTextSync(path) : '',
    set:async (value:string):Promise<void> => {
      if (!value) { if (fs.accessSync(path)) fs.unlinkSync(path); return; }
      const bytes = new util.TextEncoder().encodeInto(value);
      const file = fs.openSync(path+'.tmp',fs.OpenMode.CREATE|fs.OpenMode.WRITE_ONLY|fs.OpenMode.TRUNC);
      try {
        if (fs.writeSync(file.fd,bytes.buffer)!==bytes.byteLength) throw new Error('操作记录保存失败');
        fs.fsyncSync(file.fd);
      } finally { fs.closeSync(file); }
      fs.renameSync(path+'.tmp',path);
    }
  };
}

export async function recoverCloudWrites(context:common.UIAbilityContext,key:string,post:(route:string,body?:string,imageGeneration?:boolean)=>Promise<string>,
  turnResult:(route:string,error?:Error)=>void,retired:(id:string)=>void):Promise<void> {
  if (activeCloudWrites.has(key)) return;
  activeCloudWrites.add(key);
  let turnRoute = '';
  let recovery:AnalyticsOperation|undefined;
  try {
    const journal = cloudCommandJournal(context,key), turn = cloudTurnJournal(context,key);
    await resolveFollowTurn(undefined,turn,(route,body,images,id) => {
      recovery = analytics.begin('input_submit',{operation:'recovery',page:route==='tasks' ? 'cloud_new' : 'cloud_followup',command_id:id});
      turnRoute = route;
      return post(route,body,images);
    },turnRejected,undefined,(stage,outcome,id) => recovery?.record(stage,outcome,{'command_id':id}));
    if (turnRoute) turnResult(turnRoute);
    turnRoute = '';
    const raw = journal.get();
    if (raw) await sendCloudCommand(JSON.parse(raw) as CloudCommandIntent,journal,post,
      e => e instanceof CloudReadFailure ? e.status : 0,retired);
  } catch (e) {
    if (turnRoute) turnResult(turnRoute,e as Error);
  } finally { activeCloudWrites.delete(key); }
}
