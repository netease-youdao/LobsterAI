import { SettingsRejected } from './AgentSettings.ts';
import type { Desktop } from './DesktopCatalog';
import type { ReadViewVersion } from './ReadViewVersion';
import { readViewVersion } from './ReadViewVersion.ts';
import type { CommandRequest } from './RemoteStop';

export interface QuestionOption { label:string; description?:string }
export interface QuestionItem { questionId:string; question:string; header?:string; multiSelect?:boolean; isOther?:boolean; allowSkip?:boolean; options?:QuestionOption[] }
interface Resolution { phase:string; source?:string|null; confirmedDecision?:string|null; confirmedAt?:string|null }
export interface Decision {
  approvalId?:string; approvalVersion?:string; questionId?:string; questionVersion?:string; runId:string;
  operationDigest:string; status:string; title?:string; summary?:string; summaryTruncated?:boolean; expiresAt:string;
  remoteAllowed:boolean; requiresLocalAction:boolean; allowCancel?:boolean; resolution?:Resolution; questions?:QuestionItem[]
}
interface Features { sessionControl:boolean; remoteApproval?:boolean }
export interface DecisionCaps { enabled:boolean; capabilities:string[]; features:Features; projectionVersions:number[] }
interface Identity { sessionId:string; deviceId:string }
interface Run { runId:string; status:string }
interface Session extends Identity { run?:Run }
interface State { state:string }
interface Rows { approvals?:Decision[]; questions?:Decision[]; approvalsNextCursor?:string; questionsNextCursor?:string; state?:string }
interface View extends ReadViewVersion { displayState:string; viewVersion:string; identity:Identity; session?:Session; sessionState:string; readSeq:string; control:State; decisions:Rows; serverTime:string }
interface Legacy { session:Session; snapshotSeq:string; pendingQuestions?:Decision[]; pendingApprovals?:Decision[]; approvals?:Decision[];
  approvalsNextCursor?:string; questionsNextCursor?:string; serverTime:string }
interface Page { items:Decision[]; nextCursor?:string; readSeq?:string }
export interface DecisionView { ready:boolean; session:string; device:string; run:string; status:string; rows:Decision[]; serverTime:number; seq:string }
export type Answers = Record<string,string[]>;

export function decisionProjection(caps:DecisionCaps):number {
  const v = caps.projectionVersions ?? [];
  const names = caps.capabilities ?? [];
  if (v.includes(6) && ['question_response_v1','reply_content_v1','task_credits_v1'].every(c => names.includes(c))) { return 6; }
  if (v.includes(5) && names.includes('question_response_v1')) { return 5; }
  return v.includes(4) && names.includes('reply_content_v1') ? 4 : 0;
}
export function decisionKey(d:Decision):string {
  return JSON.stringify([d.questionId ? 'question' : 'approval',d.questionId || d.approvalId,d.runId,d.questionVersion || d.approvalVersion,d.operationDigest]);
}
function validItems(items:QuestionItem[]):boolean {
  return items.length >= 1 && items.length <= 4 && new Set(items.map(q=>q.questionId)).size === items.length &&
    items.every(q => {
      const options = q.options ?? [];
      return !!q.questionId?.trim() && !!q.question?.trim() && Array.isArray(options) &&
        options.every(o=>!!o.label?.trim()) && new Set(options.map(o=>o.label)).size === options.length &&
        (options.length > 0 || q.isOther === true || q.allowSkip === true);
    });
}
export function decisionAllowed(d:Decision,v:DecisionView,c:DecisionCaps,device:Desktop|undefined,now:number):boolean {
  if (!v.ready || !c.enabled || !c.features?.sessionControl || !device || device.deviceId !== v.device ||
    device.connectionStatus !== 'online' || !device.remoteEnabled || !!device.connectionBlockReason ||
    device.grant?.status !== 'active' || !device.grant.permissions.includes('sessions:control') ||
    !v.run || v.run !== d.runId || d.remoteAllowed !== true || d.requiresLocalAction !== false ||
    d.status !== 'pending' || d.resolution?.phase !== 'idle' || !(Date.parse(d.expiresAt) > now) ||
    !/^[0-9a-f]{64}$/.test(d.operationDigest) || !/^\d+$/.test(d.questionVersion || d.approvalVersion || '')) { return false; }
  if (d.questionId) {
    return !d.approvalId && decisionProjection(c)>=5 && c.capabilities.includes('question_response_v1') &&
      device.capabilities.includes('question_response_v1') && !['succeeded','failed','cancelled','interrupted'].includes(v.status) &&
      Array.isArray(d.questions) && validItems(d.questions);
  }
  const r = d.resolution;
  return !!d.approvalId && decisionProjection(c)>=4 && c.features.remoteApproval === true && !d.summaryTruncated &&
    c.capabilities.includes('approval_dual_control_v1') && device.capabilities.includes('approval_dual_control_v1') &&
    device.capabilities.includes('approval.respond') && 'source' in r && 'confirmedAt' in r && 'confirmedDecision' in r &&
    (r.confirmedDecision == null && r.confirmedAt == null || ['approve','deny'].includes(r.confirmedDecision || '') && Number.isFinite(Date.parse(r.confirmedAt || '')));
}
export function validAnswer(item:QuestionItem,values:string[]):boolean {
  if (!Array.isArray(values) || !item.allowSkip && !values.length || !item.multiSelect && values.length>1 ||
    new Set(values).size !== values.length) { return false; }
  const options = (item.options ?? []).map(o=>o.label);
  try {
    return values.every(v=>!!v.trim() && encodeURIComponent(v).replace(/%[a-f0-9]{2}/gi,'x').length <= 4000) &&
      values.filter(v=>!options.includes(v)).length <= (item.isOther ? 1 : 0);
  } catch { return false; }
}
export function decisionBody(id:string,d:Decision,v:DecisionView,action:string,answers:Answers,now:number):string {
  const question = !!d.questionId;
  if (question) {
    const items = d.questions ?? [];
    const valid = action === 'cancel' ? d.allowCancel && !Object.keys(answers).length :
      action === 'answer' && validItems(items) && Object.keys(answers).length === items.length &&
      items.every(q=>Object.prototype.hasOwnProperty.call(answers,q.questionId) && validAnswer(q,answers[q.questionId]));
    if (!valid) { throw new Error('请检查回答后重试'); }
  } else if (!['approve','deny'].includes(action)) { throw new Error('审批操作无效'); }
  const expiry = Date.parse(d.expiresAt);
  if (!(expiry > now)) { throw new Error('请求已过期'); }
  return JSON.stringify({commandId:id,deviceId:v.device,sessionId:v.session,type:question ? 'question_response' : 'approval_response',
    expiresAt:new Date(question ? Math.min(expiry,now+30000) : now+30000).toISOString(),
    payload:question ? {runId:d.runId,questionId:d.questionId,questionVersion:d.questionVersion,operationDigest:d.operationDigest,action,answers} :
      {runId:d.runId,approvalId:d.approvalId,approvalVersion:d.approvalVersion,operationDigest:d.operationDigest,decision:action}});
}

export async function readDecisions(get:CommandRequest,caps:DecisionCaps,session:string,device:string):Promise<DecisionView> {
  const useView = decisionProjection(caps)>=5 && caps.capabilities.includes('partial_read_view_v1');
  try { return await readDecisionPages(get,session,device,useView); }
  catch (error) {
    if (!useView || !(error instanceof SettingsRejected) || error.code !== 47017) throw error as Error;
    return readDecisionPages(get,session,device,false);
  }
}

async function readDecisionPages(get:CommandRequest,session:string,device:string,partial:boolean):Promise<DecisionView> {
  const id = encodeURIComponent(session);
  const root = '/api/remote/v1/sessions/'+id+'/';
  const viewPath = '/api/remote/v2/sessions/'+id+'/read-view?messageLimit=1';
  let metadata:Session|undefined;
  let rows:Rows;
  let ready = true;
  let baseline = '';
  let seq:string;
  let time:string;
  const readView = async (suffix:string):Promise<View> => {
    const v = JSON.parse(await get(viewPath+suffix)) as View;
    if (v.viewVersion !== '1' || v.identity.sessionId !== session || v.identity.deviceId !== device ||
      v.session && (v.session.sessionId !== session || v.session.deviceId !== device)) { throw new Error('会话身份已变化'); }
    const version = readViewVersion(v);
    if (baseline && baseline !== version) throw new Error('决策列表已更新');
    baseline = version;
    ready = ready && !!v.session && v.sessionState === 'complete' && v.control.state === 'ready' &&
      v.decisions.state === 'complete' && ['complete','partial'].includes(v.displayState);
    return v;
  };
  if (partial) {
    const v = await readView('');
    metadata = v.session; seq = v.readSeq; time = v.serverTime; rows = v.decisions;
  } else {
    const v = JSON.parse(await get(root+'snapshot?messageLimit=1')) as Legacy;
    if (v.session?.sessionId !== session || v.session.deviceId !== device) { throw new Error('会话身份已变化'); }
    metadata = v.session; seq = v.snapshotSeq; time = v.serverTime;
    rows = {approvals:v.pendingApprovals ?? v.approvals,questions:v.pendingQuestions,approvalsNextCursor:v.approvalsNextCursor,questionsNextCursor:v.questionsNextCursor};
  }
  if (!/^\d+$/.test(seq) || !Number.isFinite(Date.parse(time))) { throw new Error('会话状态缺少版本或时间'); }
  const collect = async (questions:boolean):Promise<Decision[]> => {
    let cursor = questions ? rows.questionsNextCursor : rows.approvalsNextCursor;
    let all = questions ? rows.questions ?? [] : rows.approvals ?? [];
    const seen = new Set<string>();
    while (cursor) {
      if (seen.size >= 20) throw new Error('决策分页过多，请稍后重试');
      if (seen.has(cursor)) { throw new Error('决策列表游标重复'); }
      seen.add(cursor);
      if (partial) {
        const v = await readView('&'+(questions ? 'questionsCursor=' : 'approvalsCursor=')+encodeURIComponent(cursor));
        if (v.readSeq !== seq) { throw new Error('决策列表已更新'); }
        all = all.concat((questions ? v.decisions.questions : v.decisions.approvals) ?? []);
        cursor = questions ? v.decisions.questionsNextCursor : v.decisions.approvalsNextCursor;
      } else {
        const p = JSON.parse(await get(root+(questions ? 'questions?limit=20' : 'approvals?status=pending&limit=100')+'&cursor='+encodeURIComponent(cursor))) as Page;
        if (!Array.isArray(p.items) || p.readSeq && p.readSeq !== seq) { throw new Error('决策列表已更新'); }
        all = all.concat(p.items); cursor = p.nextCursor;
      }
    }
    return all.filter(d=>d?.status === 'pending' && d.resolution?.phase !== 'finished' && !!(questions ? d.questionId : d.approvalId));
  };
  const questions = await collect(true);
  const approvals = await collect(false);
  return {ready,session,device,run:metadata?.run?.runId || '',status:metadata?.run?.status || '',rows:questions.concat(approvals).filter(d=>!metadata?.run?.runId ||
      metadata.run.runId === d.runId && !['succeeded','failed','cancelled','interrupted','timed_out'].includes(metadata.run.status)),
    serverTime:Date.parse(time),seq};
}

export interface MediaQuestion { video:boolean; text:string; cost?:string; prompt?:string; specs:string[] }
export function mediaQuestion(items?:QuestionItem[]):MediaQuestion | undefined {
  if (items?.length !== 1 || !items[0].options?.[0]?.label?.trim()) { return undefined; }
  const item = items[0];
  if (!['media_confirm_image','media_confirm_video'].includes(item.questionId)) { return undefined; }
  const video = item.questionId === 'media_confirm_video';
  const paragraphs = item.question.split(/\r?\n\s*\n/).map(p=>p.trim()).filter(p=>!!p);
  const prefix = /^(生成描述|Description)\s*[:：]\s*/i;
  const at = video ? paragraphs.findIndex(p=>prefix.test(p)) : -1;
  const prompt = at<0 ? undefined : paragraphs.splice(at).join('\n\n').replace(prefix,'').trim();
  const spec = /^(模型|清晰度|时长|画面比例|含音频|参考素材|model|resolution|duration|aspect ratio|with audio|references)(?:\s*[:：].*|$)/i;
  const index = video ? paragraphs.findIndex(p=>p.split('\n').every(line=>spec.test(line.trim()))) : -1;
  const specs = index<0 ? [] : paragraphs.splice(index,1)[0].split('\n');
  const cost = (prompt !== undefined || specs.length) && paragraphs.length ? paragraphs.shift() :
    paragraphs.length>1 ? paragraphs.pop() : undefined;
  return {video,text:paragraphs.join('\n\n'),specs,prompt,cost};
}

export function confirmedDecisionBody(commandId:string,shown:Decision,fresh:DecisionView,caps:DecisionCaps,
  device:Desktop|undefined,run:string,baseline:boolean,action:string,answers:Answers):string {
  const match = fresh.rows.find(d=>decisionKey(d) === decisionKey(shown));
  if (!baseline || run !== fresh.run || !match || JSON.stringify(match) !== JSON.stringify(shown) ||
    !decisionAllowed(match,fresh,caps,device,fresh.serverTime)) { throw new Error('请求已更新，请重新确认'); }
  return decisionBody(commandId,match,fresh,action,answers,fresh.serverTime);
}
