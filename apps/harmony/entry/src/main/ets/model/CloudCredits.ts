import type { ActivityRow } from './CloudActivity';
import type { TurnTokens } from './TurnTokens';

export interface CloudUsage {
  details?:TurnTokens;
  schemaVersion:number; source:string; billingScope:string; status:string; displayCreditsUsed?:string|null;
}
export function validUsage(raw?:CloudUsage):boolean {
  if (!raw || raw.schemaVersion!==1 || raw.source!=='cloud_ledger' || !['personal','enterprise'].includes(raw.billingScope)) return false;
  if (raw.status==='pending' || raw.status==='unavailable') return raw.displayCreditsUsed == null;
  return ['settled','partial'].includes(raw.status) && typeof raw.displayCreditsUsed==='string' && /^(0|[1-9][0-9]{0,11})\.[0-9]{2}$/.test(raw.displayCreditsUsed);
}
export function mergeUsage(previous:CloudUsage|undefined,raw?:CloudUsage):CloudUsage|undefined {
  if (!validUsage(raw) || previous?.status==='settled' && raw!.status==='pending') return previous;
  return raw;
}
export function usageLabel(usage:CloudUsage|undefined):string {
  if (!validUsage(usage)) return '';
  if (usage!.status==='pending') return '统计中';
  if (usage!.status==='partial') return '≥'+usage!.displayCreditsUsed;
  return usage!.displayCreditsUsed || '';
}
export function usageHosts(rows:ActivityRow[],current?:string):Map<string,string> {
  const hosts = new Map<string,string>();
  for (const row of rows) {
    const m = row.message;
    if (row.processMessage || m?.role!=='assistant' || m.contentRef) continue;
    if (!(m.text || (m.blocks || []).filter(b => b.type!=='thinking').map(b => b.text || '').join('\n')).trim()) continue;
    const owner = m.runId || current;
    if (owner) hosts.set(owner,row.key);
  }
  return hosts;
}
interface RunResult { id:string; taskId:string; status:string; turnUsage?:CloudUsage }
export async function refreshCurrentUsage(task:string,id:string,read:(path:string)=>Promise<string>,current:()=>boolean,
  record:(usage?:CloudUsage)=>CloudUsage|undefined,wait:(ms:number)=>Promise<void>,httpStatus:(e:Error)=>number):Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return;
  const delays = [2000,5000,15000];
  for (let attempt=0;current();attempt++) {
    try {
      const run = JSON.parse(await read('runs/'+id+'?includeTurnUsage=true')) as RunResult;
      if (!current() || run.id!==id || run.taskId!==task) return;
      const usage = record(run.turnUsage);
      if (!['succeeded','failed','cancelled'].includes(run.status) || usage && !['pending','partial'].includes(usage.status)) return;
    } catch (e) {
      const code = httpStatus(e as Error);
      if (!current() || (code>0 && code<500 && code!==408 && code!==429)) return;
    }
    if (attempt===delays.length) return;
    await wait(delays[attempt]);
  }
}
