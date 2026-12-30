import { stepSummary, transientStep } from './ActivitySteps.ts';
import type { CloudTimelineItem,CloudTool,RunNotice } from './CloudTasks';
import { visibleText } from './Conversation.ts';
import { activityIconName } from './ToolCalls.ts';
import type { TurnTokens } from './TurnTokens';

export interface ActivityRow extends CloudTimelineItem {
  details?:TurnTokens;
  processMessage?:boolean;
  sectionKey?:string;
  sectionKind?:string;
  endsWithTool?:boolean;
  activityTool?:string;
  rowTop?:number;
  rowBottom?:number;
  inlineNotice?:RunNotice;
  imageRun?:string;
  continuationHint?:string; shareable?:boolean; replyFooter?:boolean; modelLabel?:string; credits?:string; owner?:string; noticeRun?:RunNotice; historical?:boolean;
  header?:string;
  open?:boolean;
  thought?:string;
  notice?:boolean;
  active?:boolean;
  earlier?:ActivityRow[];
  revision?:string;
}
interface Section { key:string; steps?:ActivityRow[]; answer?:ActivityRow }
function answerStartIndex(sections:Section[]):number {
  let start = 0;
  sections.forEach((section,index) => { if (section.steps) start = index+1; });
  if (!start || !sections[start-1].steps?.some(step => !!step.tool)) return start;
  // Progress can follow the last tool. Keep the last consecutive reply with all its blocks.
  let answer = start;
  for (let i=start; i<sections.length; i++) {
    const row = sections[i].answer;
    const message = row?.message;
    if (message?.role!=='assistant' || message.contentRef || message.status==='error' ||
      (!row?.files?.length && !visibleText(message).trim())) break;
    answer = i;
  }
  return answer;
}

function transient(tool?:CloudTool):boolean {
  return transientStep(tool?.name,tool?.inputSummary);
}

function processTitle(dates:number[]):string {
  let lo = Infinity, hi = -Infinity;
  for (const date of dates) { lo = Math.min(lo,date); hi = Math.max(hi,date); }
  const s = Math.floor((hi-lo)/1000);
  if (s < 1) return '执行过程';
  const m = Math.floor(s/60);
  return '耗时 '+(m>=60 ? Math.floor(m/60)+'小时 '+m%60+'分钟' : m ? m+'分钟 '+s%60+'秒' : s+'秒');
}

export function cloudActivityRows(timeline:CloudTimelineItem[],runId:string|undefined,status:string|undefined,
  expanded:string[],single:(tool:CloudTool)=>string):ActivityRow[] {
  const rows:ActivityRow[] = [];
  let sections:Section[] = [], steps:ActivityRow[] = [], dates:number[] = [], owner:string|undefined;
  let lastResponse = false;
  const last = timeline.filter(r => r.artifact || r.tool || r.message && r.message.role !== 'user').pop();
  function flushSteps():void {
    if (steps.length) sections.push({key:'activity/'+steps[0].key,steps});
    steps = [];
  }
  function showSection(section:Section,live:boolean):void {
    if (section.answer) { rows.push(section.answer); return; }
    const list = section.steps || [];
    const tools:CloudTool[] = [];
    list.forEach(r => { if (r.tool) tools.push(r.tool); });
    const open = expanded.includes(section.key);
    if (!live) {
      if (tools.length>1) {
        const work = tools.filter(tool => !transient(tool));
        const names = (work.length ? work : tools).map(tool => tool.name || '');
        const header = work.length > 1 ? stepSummary(names.map(name => ({ name }))) : single(work[0] ?? tools[tools.length-1]);
        rows.push({key:section.key,header,activityTool:activityIconName(names),owner,open});
        if (!open) return;
      }
      rows.push(...list); return;
    }
    const work = list.map((step,index) => step.tool && !transient(step.tool) ? index : -1).filter(i => i>=0);
    let start = work.length>5 ? work[work.length-5] : 0;
    while (start>0 && list[start-1].thought !== undefined) start--;
    const earlier:ActivityRow[] = [], recent:ActivityRow[] = [];
    for (let i=0;i<list.length;i++) {
      const step = list[i], required = ['waiting_user','waiting_approval'].includes(step.tool?.status || '');
      if (required || (i>=start && (!transient(step.tool) || i===list.length-1))) {
        step.active = i === list.length-1; recent.push(step);
      } else if (i<start) earlier.push(step);
    }
    if (earlier.length) {
      const count = earlier.filter(step => step.tool && !transient(step.tool)).length;
      rows.push({key:section.key,owner,header:open ? '收起更早步骤' : '显示更早的 '+count+' 步',open,earlier:open ? earlier : undefined});
    }
    rows.push(...recent);
  }
  function flushTurn():void {
    flushSteps();
    const live = !!status && !['succeeded','failed','cancelled'].includes(status) && (owner ? owner===runId : lastResponse);
    const answerStart = answerStartIndex(sections);
    const fold = !live && answerStart>0 && answerStart<sections.length;
    const process = fold ? 'process/'+sections[0].key : '';
    const open = !fold || expanded.includes(process);
    if (fold) rows.push({key:process,sectionKey:process,sectionKind:'process',owner,header:processTitle(dates),open});
    sections.forEach((s,i) => {
      if (fold && !open && i<answerStart) return;
      if (i<answerStart && s.answer?.message) {
        s.answer = Object.assign({},s.answer,{processMessage:true});
      }
      const tailLive = live && i===sections.length-1 && (status!=='waiting_user' ||
        !!s.steps?.some(r => r.tool?.status==='running' && !r.tool?.outcome));
      const start = rows.length;
      showSection(s,tailLive);
      const inProcess = fold && i<answerStart;
      if (inProcess || s.steps) {
        for (let j=start;j<rows.length;j++) {
          rows[j] = Object.assign({},rows[j],{sectionKey:inProcess ? process : s.key,
            endsWithTool:!!s.steps && !!s.steps[s.steps.length-1]?.tool,
            sectionKind:inProcess ? 'process' : 'activity'});
        }
      }
    });
    sections = []; dates = []; owner = undefined; lastResponse = false;
  }
  function addDate(value?:string):void {
    const time = Date.parse(value || '');
    if (Number.isFinite(time)) dates.push(time);
  }
  for (const row of timeline) {
    const m = row.message, t = row.tool;
    if (row.question) { flushTurn(); rows.push(row); continue; }
    if (m?.role==='user') { flushTurn(); rows.push(row); addDate(m.createdAt); continue; }
    const next = m?.runId || t?.runId || row.artifact?.runId;
    if (owner && next && owner!==next) flushTurn();
    owner = owner || next; lastResponse = lastResponse || row===last;
    addDate(m?.createdAt || t?.createdAt); addDate(t?.startedAt); addDate(t?.finishedAt); addDate(t?.updatedAt);
    if (t) { steps.push(row); continue; }
    if (row.artifact) { flushSteps(); sections.push({key:row.key,answer:row}); continue; }
    if (!m) continue;
    const thoughts = (m.blocks || []).filter(b => b.type==='thinking' && !!b.text?.trim());
    const hasSummary = thoughts.some(b => b.displayKind==='summary');
    thoughts.filter(b => !(hasSummary && b.displayKind==='activity')).forEach((b,i) => {
      const notice = b.displayKind === 'activity';
      const previous = steps[steps.length - 1];
      if (notice && previous?.notice && previous.owner === owner && previous.thought?.trim() === b.text?.trim()) {
        return;
      }
      steps.push({key:row.key+'/thinking/'+(b.blockId || b.id || String(i)),owner,thought:b.text,notice,revision:m.revision});
    });
    if (row.files?.length || m.contentRef || m.assets?.length || m.attachments?.length || m.text?.trim() || m.blocks?.some(b => b.type!=='thinking' && !!b.text?.trim())) {
      flushSteps(); sections.push({key:row.key,answer:row});
    }
  }
  flushTurn(); return rows;
}
