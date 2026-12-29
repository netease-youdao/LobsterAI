import type { AnalyticsOperation } from './AppAnalytics';
export interface CloudChoice { id:string; label?:string; description?:string }
interface InputPolicy { allowText?:boolean; multiple?:boolean }
export interface CloudQuestion {
  questionId:string; version:string; runId:string; status:string; prompt?:string; expiresAt?:string;
  firstSeq?:string; options?:CloudChoice[]; inputPolicy?:InputPolicy;
}
export function questionDraftKey(task:string,q:CloudQuestion|undefined):string {
  return q ? JSON.stringify([task,q.runId,q.questionId,q.version]) : '';
}
export function toggleAnswerOption(selected:string[],id:string,multiple:boolean):string[] {
  if (selected.includes(id)) return selected.filter(value => value!==id);
  return multiple ? selected.concat(id) : [id];
}
export function pendingQuestion(q:CloudQuestion,run:string|undefined,status:string|undefined,now:number):boolean {
  return status === 'waiting_user' && !!run && q.runId === run && !!q.questionId && !!q.version &&
    q.status === 'pending' && Date.parse(q.expiresAt || '')>now;
}
export function questionStatus(q:CloudQuestion,now:number):string {
  if (q.status==='answered') return '已回答';
  if (q.status==='cancelled') return '已取消';
  if (q.status==='expired' || q.status==='pending' && Date.parse(q.expiresAt || '')<=now) return '问题已过期';
  return '';
}

// The quote is sent as prose. Keep unfamiliar formats and decisions neutral.
const imageQuoteHeader = /^是否使用\s*(.+?)\s*生成一张\s*[^？?\n]+图片[？?]\s*本次最多使用\s*(\d+(?:\.\d+)?)\s*积分。?[ \t]*(?:$|[\r\n])/;
export function answeredQuestionSummary(q:CloudQuestion,translate:(text:string)=>string):string {
  const header = (q.prompt || '').slice(0,256).trim().replace(/\*\*/g,'');
  const match = imageQuoteHeader.exec(header);
  if (match) {
    return translate('生成图片 · %s · 最多 %s 积分').replace('%s',match[1]).replace('%s',match[2]);
  }
  return header.split(/[\r\n]/,1)[0] || translate('任务提问');
}
export interface CloudAnswer { text?:string; optionIds?:string[] }
export interface CloudPromptLayout { reserve:number; available:number; body:number }

// ConversationPrompt reserves the composer until the IME opens. When the
// window is very short, keep the actions reachable before reserving that space.
export function cloudPromptLayout(pageHeight:number,composerHeight:number,keyboard:boolean,stacked:boolean):CloudPromptLayout {
  const height = Math.max(1,pageHeight-16);
  const controls = 44 + 16 + 22 + (stacked ? 96 : 44) + 2;
  const reserve = keyboard ? 0 : Math.max(0,Math.min(composerHeight,height-controls-64));
  const available = height-reserve;
  const body = Math.max(64,Math.min(available-controls,350,Math.max(108,available*0.44)));
  return {reserve,available,body};
}

export function cloudAnswer(q:CloudQuestion,text:string,choices:string[]):CloudAnswer|undefined {
  const value = text.trim(), ids = Array.from(new Set(choices)).sort();
  if (!value && !ids.length || value && q.inputPolicy?.allowText === false || ids.length>1 && q.inputPolicy?.multiple === false ||
    ids.some(id => !q.options?.some(o => o.id === id))) return undefined;
  return {text:value || undefined,optionIds:ids.length ? ids : undefined};
}
export interface CloudCommandIntent { kind?:'answer'|'delete'|'cancel'; run?:string; task:string; question?:string; command:string; version:string; answer?:CloudAnswer }
interface Receipt { runId?:string; taskId:string; commandId:string; status:string; kind:string }
export interface AnswerJournal { get:()=>string; set:(s:string)=>Promise<void> }
export async function sendCloudCommand(intent:CloudCommandIntent,journal:AnswerJournal,request:(path:string,body?:string)=>Promise<string>,
  status:(e:Error)=>number, onDelete?:(task:string)=>void, operation?:AnalyticsOperation):Promise<boolean> {
  let outcome = 'failed';
  try {
    return await dispatchCommand(intent,journal,request,status,onDelete,(value:string) => { outcome = value; });
  } finally {
    operation?.finish(outcome);
  }
}
async function dispatchCommand(intent:CloudCommandIntent,journal:AnswerJournal,request:(path:string,body?:string)=>Promise<string>,
  status:(e:Error)=>number,onDelete:((task:string)=>void)|undefined,report:(value:string)=>void):Promise<boolean> {
  const old = journal.get();
  const saved:CloudCommandIntent = old ? JSON.parse(old) as CloudCommandIntent : intent;
  const kind = saved.kind || 'answer';
  if (!['delete','answer','cancel'].includes(kind) || kind==='answer' && !saved.answer) throw new Error('操作记录无效');
  const ids = [saved.command,saved.task];
  if (kind==='cancel') ids.push(saved.run || '');
  if (kind==='answer') ids.push(saved.question || '');
  if (!ids.every(id => typeof id==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id))) throw new Error('操作记录无效');
  if (!old) await journal.set(JSON.stringify(saved));
  let raw:string|undefined;
  let result = 'failed';
  if (old) {
    try { raw = await request('commands/'+saved.command); }
    catch (e) { if (status(e as Error)!==404) throw e as Error; }
  }
  try {
    if (!raw) {
      const path = kind==='cancel' ? 'runs/'+saved.run+'/cancel' : kind==='delete' ? 'tasks/'+saved.task+'/delete' : 'questions/'+saved.question+'/answer';
      raw = await request(path,JSON.stringify({commandId:saved.command,expectedVersion:saved.version,answer:kind==='answer' ? saved.answer : undefined}));
    }
    const receipt = JSON.parse(raw) as Receipt;
    if (receipt.taskId!==saved.task || receipt.commandId!==saved.command || receipt.kind!==kind || (kind==='cancel' && receipt.runId!==saved.run) ||
      !['accepted','applied'].includes(receipt.status)) throw new Error('回执与当前操作不匹配');
    if (!old) result = receipt.status;
  } catch (e) {
    const code = status(e as Error);
    if (!old && !raw) report(code>=400 && code<500 && ![401,408,429].includes(code) ? 'rejected' : 'unconfirmed');
    if (code>=400 && code<500 && ![401,408,429].includes(code)) await journal.set('');
    throw e as Error;
  }
  await journal.set('');
  report(result);
  if (kind==='delete') onDelete?.(saved.task);
  return !old || (kind===(intent.kind || 'answer') && saved.task===intent.task && saved.run===intent.run && saved.question===intent.question && saved.version===intent.version &&
    JSON.stringify(saved.answer)===JSON.stringify(intent.answer));
}
