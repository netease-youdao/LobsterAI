import type { CloudTimelineItem,CloudTool,RunNotice } from './CloudTasks';

export interface ActivityRow extends CloudTimelineItem {
  sectionKey?:string;
  sectionKind?:string;
  indent?:number;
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
interface ProcessAction { action?:string }

function transient(tool?:CloudTool):boolean {
  const name = (tool?.name || '').toLowerCase().replace(/[\s_]/g,'');
  if (['progresscard','updateplan','todowrite'].includes(name)) return true;
  if (name !== 'process') return false;
  try {
    const input = JSON.parse(tool?.inputSummary || '') as ProcessAction;
    return ['poll','log','list'].includes(input.action?.trim().toLowerCase() || '');
  } catch { return false; }
}
function groupLabel(tools:CloudTool[],single:(tool:CloudTool)=>string):string {
  let work = tools.filter(t => !transient(t));
  if (!work.length) work = tools.slice(-1);
  if (work.length === 1) return single(work[0]);
  const counts = [0,0,0,0];
  for (const t of work) {
    const n = (t.name || '').toLowerCase().replace(/[\s_]/g,'');
    if (['exec','bash','shell'].includes(n)) counts[0]++;
    else if (['read','readfile'].includes(n)) counts[1]++;
    else if (['write','writefile','edit','editfile','multiedit'].includes(n)) counts[2]++;
    else counts[3]++;
  }
  const labels = ['运行了 '+counts[0]+' 个命令','读取了 '+counts[1]+' 个文件','进行了 '+counts[2]+' 次编辑','调用了 '+counts[3]+' 次工具'];
  return labels.filter((_,i) => counts[i]>0).join('、');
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
        rows.push({key:section.key,header:groupLabel(tools,single),owner,open});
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
    let answerStart = 0;
    sections.forEach((s,i) => { if (s.steps) answerStart = i+1; });
    const fold = !live && answerStart>0 && answerStart<sections.length;
    const process = fold ? 'process/'+sections[0].key : '';
    const open = !fold || expanded.includes(process);
    if (fold) rows.push({key:process,sectionKey:process,sectionKind:'process',owner,header:processTitle(dates),open});
    sections.forEach((s,i) => {
      if (fold && !open && i<answerStart) return;
      const tailLive = live && i===sections.length-1 && (status!=='waiting_user' ||
        !!s.steps?.some(r => r.tool?.status==='running' && !r.tool?.outcome));
      const start = rows.length;
      showSection(s,tailLive);
      const inProcess = fold && i<answerStart;
      if (inProcess || s.steps) {
        for (let j=start;j<rows.length;j++) {
          const extraIndent = !tailLive && rows[start].header && j>start ? 12 : 0;
          rows[j] = Object.assign({},rows[j],{sectionKey:inProcess ? process : s.key,
            sectionKind:inProcess ? 'process' : 'activity',indent:(inProcess ? 12 : 0)+extraIndent});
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
      steps.push({key:row.key+'/thinking/'+(b.blockId || b.id || String(i)),owner,thought:b.text,notice:b.displayKind==='activity',revision:m.revision});
    });
    if (row.files?.length || m.contentRef || m.assets?.length || m.attachments?.length || m.text?.trim() || m.blocks?.some(b => b.type!=='thinking' && !!b.text?.trim())) {
      flushSteps(); sections.push({key:row.key,answer:row});
    }
  }
  flushTurn(); return rows;
}
