import type { AnswerJournal } from './CloudQuestions';
import type { CloudInputAsset } from './CloudUploads';

export interface TurnModel { modelRef:string; version:string }
interface TurnInput { text:string; assets:CloudInputAsset[] }
interface TurnBody { requestId:string; expectedVersion?:string; catalogVersion?:string; executionMode?:string; input:TurnInput; model?:TurnModel }
export interface FollowTurn { imageGeneration?:boolean; task?:string; body:TurnBody }
interface TurnReceipt {requestId:string; resourceState?:string; task?:{id:string}; run?:{id:string;taskId?:string}; inputMessageId?:string}

export function textTurn(task:string,version:string,text:string,requestId:string,model?:TurnModel,assets:CloudInputAsset[] = [],imageGeneration:boolean = false):FollowTurn {
  return {imageGeneration,task,body:{requestId,expectedVersion:version,input:{text,assets},model}};
}

export function createTurn(version:string,mode:string,text:string,requestId:string,model:TurnModel,assets:CloudInputAsset[] = [],imageGeneration:boolean = false):FollowTurn {
  return {imageGeneration,body:{requestId,catalogVersion:version,executionMode:mode==='file_processing' ? mode : undefined,input:{text,assets},model}};
}

export async function resolveFollowTurn(intent:FollowTurn|undefined,journal:AnswerJournal,
  post:(route:string,body:string,imageGeneration:boolean,requestId:string)=>Promise<string>,rejected:(err:Error)=>boolean,confirmed?:(task:string,runId:string,inputMessageId:string)=>void,
  onStage?:(stage:string,outcome:string,requestId:string)=>void):Promise<boolean> {
  const pending = journal.get();
  if (!pending && !intent) return false;
  const saved = pending ? JSON.parse(pending) as FollowTurn : intent!;
  const validId = (s:string|undefined):boolean => typeof s==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(s);
  const create = saved.task===undefined && !!saved.body.catalogVersion && !!saved.body.model?.modelRef && !!saved.body.model.version;
  if ((!create && (!validId(saved.task) || !saved.body.expectedVersion)) || !validId(saved.body.requestId) || (!saved.body.input.text.trim() && !saved.body.input.assets.length)) throw new Error('操作记录无效');
  const report = (stage:string,outcome:string):void => {
    try { onStage?.(stage,outcome,saved.body.requestId); } catch { /* Reporting is optional. */ }
  };
  if (!pending) {
    try { await journal.set(JSON.stringify(saved)); }
    catch (e) { report('local_result','failed'); throw e as Error; }
    report('local_result','accepted');
  }
  let raw:string;
  try {
    raw = await post(create ? 'tasks' : 'tasks/'+saved.task+'/runs',JSON.stringify(saved.body),saved.imageGeneration===true,saved.body.requestId);
  } catch (e) {
    const terminal = rejected(e as Error);
    report('receipt',terminal ? 'rejected' : 'unconfirmed');
    if (terminal) await journal.set('');
    throw e as Error;
  }
  let receipt:TurnReceipt;
  let deleted = false;
  try {
    receipt = JSON.parse(raw) as TurnReceipt;
    if (receipt.requestId!==saved.body.requestId) throw new Error('回执与当前操作不匹配');
    if (receipt.resourceState==='deleted') {
      await journal.set('');
      deleted = true;
      throw new Error('云端任务已删除');
    }
    if (!validId(receipt.task?.id) || !create && receipt.task?.id!==saved.task || !validId(receipt.run?.id) || receipt.run?.taskId!==undefined && receipt.run.taskId!==receipt.task?.id ||
        !validId(receipt.inputMessageId)) throw new Error('回执与当前操作不匹配');
    await journal.set('');
  } catch (e) {
    report('receipt',deleted ? 'rejected' : 'failed');
    throw e as Error;
  }
  report('receipt','accepted');
  confirmed?.(receipt.task!.id,receipt.run!.id,receipt.inputMessageId!);
  return !!intent && intent.task===saved.task && intent.body.executionMode===saved.body.executionMode && saved.body.input.text===intent.body.input.text &&
    JSON.stringify(saved.body.input.assets.map(a => a.sha256))===JSON.stringify(intent.body.input.assets.map(a => a.sha256)) &&
    saved.body.model?.modelRef===intent.body.model?.modelRef && saved.body.model?.version===intent.body.model?.version;
}
