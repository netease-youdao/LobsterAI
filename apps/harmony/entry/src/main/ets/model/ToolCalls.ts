/* eslint-disable @typescript-eslint/no-wrapper-object-types -- ArkTS Object also accepts primitive JSON values. */
import { type ActivityStep, editTools, stepSummary, transientStep } from './ActivitySteps.ts';
import type { Artifact } from './Artifacts';
import { type DesktopRun, terminalRunStatuses } from './DesktopRunPresentation.ts';
import { generatedImageNames, isImageDeliveryNotice, replacesImagePlaceholder, withoutImageMediaLines } from './GeneratedImagePresentation.ts';
import type { ModelChange } from './SessionModelSelection';
import type { ContentPointer } from './ShareReplyContent';

export interface ToolBlock extends Artifact {
  contentRef?:ContentPointer;
  assetId?: string;
  version?: string;
  type: string;
  text?: string;
  blockId?: string;
  id?: string;
  toolCallId?: string;
  toolName?: string;
  display?: ToolDisplay;
  displayKind?: string;
  displayMode?: string;
  displayStatus?: string;
}
export interface ToolDisplay { kind?: string; status?: string; mode?: string }
export interface ToolState { runId?:string; startedAt?: string; finishedAt?: string; toolCallId: string; name?: string; summary?: string; status?: string; error?: string }
export interface ReplyAvailability {
  ordinal?: string;
  displayOrdinal?: string;
  preview?: string;
  contentState?: string;
  contentUnavailableReason?: string;
}
export interface ToolMessage extends ReplyAvailability {
  type?:string;
  revision?:string;
  messageId: string;
  createdAt?: string;
  role: string;
  runId?: string;
  status?: string;
  text?: string;
  blocks?: ToolBlock[];
}
export interface ReplyBlockRequest { message:string; block:ToolBlock; key:string }
export function blockContentKey(message:string,block:ToolBlock):string {
  const ref = block.contentRef;
  return JSON.stringify([message,block.blockId,ref?.contentId,ref?.version,ref?.sha256,ref?.format,ref?.sizeBytes]);
}
export function displayMessageBlocks<T extends ToolMessage>(message:T,values:Map<string,string>):T {
  if (!message.blocks?.some(b => b.contentRef && values.has(blockContentKey(message.messageId,b)))) return message;
  const blocks = message.blocks.map(block => {
    if (!block.contentRef) return block;
    const text = values.get(blockContentKey(message.messageId,block));
    return text === undefined ? block : {...block,text,contentRef:undefined};
  });
  return {...message,blocks};
}
export interface ToolCall {
  pending?:ReplyBlockRequest[];
  input?: ToolBlock;
  output?: ToolBlock;
  state?: ToolState;
  active: boolean;
}
export interface TimelinePart {
  responseStart?:number;
  folded?:boolean;
  pending?:ReplyBlockRequest[];
  reference?:boolean;
  modelChange?:ModelChange;
  key: string;
  source: number;
  text?: string;
  showActivity: boolean;
  call?: ToolCall;
  attachment?: ToolBlock;
  artifacts?: Artifact[];
  displayedFileNames?: string[];
  plainText?: string;
  desktopHint?: string;
  desktopOnly?: boolean;
  literalBody?: boolean;
  unsupported?: boolean;
  errorText?: string;
  historical?: boolean;
  notice?: string;
  compaction?: boolean;
  thought?: string;
  thinkingLive?: boolean;
  footerSource?: number;
  processTitle?: string;
  activityTitle?: string;
  activityTool?: string;
  activityError?: boolean;
  processNotice?: boolean;
}

export function replyTime(instant?: string): string {
  if (!instant) { return ''; }
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) { return ''; }
  const two = (n: number): string => String(n).padStart(2,'0');
  return date.getFullYear() + '/' + two(date.getMonth()+1) + '/' + two(date.getDate()) +
    ' ' + two(date.getHours()) + ':' + two(date.getMinutes());
}

export function replyCopyText(message: ToolMessage): string {
  const text = (message.blocks ?? []).filter(b => b.type === 'text' || b.type === 'markdown')
    .map(b => b.text).filter(value => value !== undefined).join('\n\n').trim();
  return text || (message.text ?? '').trim();
}

function compaction(block: ToolBlock): boolean {
  return (block.displayKind ?? block.display?.kind) === 'context_compaction';
}

function manualNotice(block: ToolBlock): boolean {
  return (block.displayMode ?? block.display?.mode) === 'manual';
}

type TimelineTranslation = (source:string) => string;
function noticeText(block: ToolBlock,translate:TimelineTranslation): string {
  const text = block.text ?? '';
  if (!compaction(block) || (manualNotice(block) && text.trim())) { return text; }
  switch (block.displayStatus ?? block.display?.status) {
    case 'running': return translate('正在整理上下文');
    case 'retrying': return translate('正在重试整理上下文');
    case 'failed': return translate('上下文整理失败');
    case 'completed': return translate('上下文已整理');
    default: return text.trim() ? text : translate('上下文整理');
  }
}

// RemoteActivityLayout.footerMessage only considers answer text after the last execution step.
function footerOwner(group: ToolMessage[]): number {
  const inputs = new Set<string>();
  group.forEach(m => (m.blocks ?? []).forEach(b => {
    if (b.type === 'tool_input' && b.toolCallId) { inputs.add(b.toolCallId); }
  }));
  let owner = -1;
  group.forEach((message,index) => {
    const blocks = message.blocks ?? [];
    if (!blocks.length && message.role === 'assistant' && message.status !== 'error' && message.text?.trim()) { owner = index; }
    blocks.forEach(b => {
      if (b.type === 'tool_output' && b.toolCallId && inputs.has(b.toolCallId)) { return; }
      if (b.type === 'thinking' || b.type === 'tool_input' || b.type === 'tool_output' ||
        (b.type === 'notice' && ((b.displayKind ?? b.display?.kind) === 'model_reconnect' || (compaction(b) && !manualNotice(b))))) {
        owner = -1;
      } else if (message.role === 'assistant' && (b.type === 'text' || b.type === 'markdown') &&
        b.text?.trim() && b.text.trim() !== '请升级 App 查看完整内容') { owner = index; }
    });
  });
  return owner;
}

const decisionStatuses = ['waiting_user', 'waiting_approval'];
const liveRunStatuses = ['starting', 'queued', 'running'];

function requiresAction(row:TimelinePart):boolean {
  return decisionStatuses.includes(row.call?.state?.status ?? '');
}

function pendingDecision(runId: string | undefined, states: ToolState[]): boolean {
  return !!runId && states.some(tool => tool.runId === runId && decisionStatuses.includes(tool.status ?? ''));
}

export function waitingForDesktopReply(runId: string, messages: ToolMessage[], rows: TimelinePart[], states: ToolState[]): boolean {
  if (!runId || pendingDecision(runId, states)) return false;
  // A streamed message may exist before its first text block is visible.
  return !rows.some(row => {
    if (row.showActivity) return true;
    const message = messages[row.source];
    return !row.reference && message?.runId === runId && (message.role === 'assistant' || requiresAction(row));
  });
}

export function desktopActivityLabel(row: TimelinePart, language: string): string {
  if (row.thought !== undefined || row.plainText === '') return '正在思考';
  if (row.call?.active) {
    if (toolName(row.call) === 'ask_user_question') return '正在准备提问';
    return callTitle(row.call, language);
  }
  if (row.call || row.notice || row.artifacts || row.attachment || row.unsupported) return '正在处理';
  return '正在生成回复';
}

function transientCall(call:ToolCall):boolean {
  return transientStep(toolName(call),call.input?.text);
}

export function activityIconName(names:string[]):string {
  const normalized = names.map(name => name.toLowerCase().replace(/[\s_]/g,''));
  for (const kinds of [['cloudexec','exec','bash','shell','process'],['read','readfile'],
    editTools]) {
    const match = normalized.find(name => kinds.includes(name));
    if (match) return match;
  }
  return names[0];
}

const runningToolStatuses = ['pending', ...liveRunStatuses, ...decisionStatuses];

export function failedTool(call:ToolCall):boolean {
  return ['failed','cancelled'].includes(call.state?.status ?? '') ||
    [call.input,call.output].some(block => (block?.displayKind ?? block?.display?.kind) === 'error');
}

function activityStep(call:ToolCall):ActivityStep {
  const name = toolName(call);
  if (!editTools.includes(name.toLowerCase().replace(/[\s_]/g,''))) return {name};
  const block = call.input ?? call.output;
  const incomplete = call.state?.status ? runningToolStatuses.includes(call.state.status) :
    ['running','incomplete','interrupted'].includes(block?.displayStatus ?? block?.display?.status ?? '');
  return {name,path:field(fields(block?.text ?? ''),pathKeys),failed:failedTool(call),incomplete};
}

// Inputs and outputs have already been paired. Only adjacent activity belongs
// to the same disclosure, even when the blocks span multiple messages.
function settledSteps(steps:TimelinePart[],expanded:string[],translate:TimelineTranslation,language:string):TimelinePart[] {
  const ordinary = steps.filter(row => !requiresAction(row));
  const calls:ToolCall[] = [];
  ordinary.forEach(row => { if (row.call) calls.push(row.call); });
  if (calls.length < 2) return steps;
  const work = calls.filter(call => !transientCall(call));
  const details = work.map(activityStep);
  const title = work.length > 1 ? translate(stepSummary(details)) : callTitle(work[0] ?? calls[calls.length-1],language);
  const first = ordinary[0];
  const key = 'group:' + ordinary[ordinary.length-1].key;
  const header:TimelinePart = {key,source:first.source,folded:first.folded,showActivity:false,
    activityTitle:title,activityError:details.some(step => !!step.failed),
    activityTool:activityIconName((work.length ? work : calls).map(toolName))};
  const result = [header];
  if (expanded.includes(key)) ordinary.forEach(row => result.push(row));
  return result.concat(steps.filter(requiresAction));
}

function liveSteps(steps:TimelinePart[],expanded:string[],translate:TimelineTranslation):TimelinePart[] {
  const work:number[] = [];
  steps.forEach((row,index) => { if (row.call && !transientCall(row.call)) work.push(index); });
  let start = work.length > 5 ? work[work.length-5] : 0;
  while (start > 0 && steps[start-1].thought !== undefined) start--;
  const count = work.filter(index => index < start && !requiresAction(steps[index])).length;
  const key = 'earlier:' + steps[0].key;
  const open = expanded.includes(key);
  const result:TimelinePart[] = [];
  if (count) {
    const title = (open ? '收起更早的 ' : '显示更早的 ')+count+' 步';
    result.push({key,source:steps[0].source,showActivity:false,activityTitle:translate(title)});
  }
  steps.forEach((row,index) => {
    if (requiresAction(row) || (index < start ? open : !row.call || !transientCall(row.call) || index === steps.length-1)) {
      result.push(row);
    }
  });
  return result;
}

function groupActivity(rows:TimelinePart[],offset:number,active:boolean,expanded:string[],translate:TimelineTranslation,
  language:string):void {
  const turn = rows.splice(offset);
  let index = 0;
  while (index < turn.length) {
    const first = turn[index];
    if (!first.call && first.thought === undefined) {
      rows.push(first);
      index++;
      continue;
    }
    const start = index++;
    while (index < turn.length && turn[index].folded === first.folded &&
      (turn[index].call || turn[index].thought !== undefined)) index++;
    const steps = turn.slice(start,index);
    const tail = active && index === turn.length;
    if (tail && steps[steps.length-1].thought !== undefined) steps[steps.length-1].thinkingLive = true;
    const displayed = tail ? liveSteps(steps,expanded,translate) : settledSteps(steps,expanded,translate,language);
    displayed.forEach(row => rows.push(row));
  }
}

function foldProcess(rows: TimelinePart[], offset: number, group: ToolMessage[], groupStart: number, expanded: string[],translate:TimelineTranslation,terminalNotice:boolean): void {
  if (!group.length) { return; }
  const first = offset + (group[0].role === 'user' ? 1 : 0);
  const response = rows.slice(first);
  let last = -1;
  response.forEach((r,i) => { if (r.call || r.thought !== undefined || r.processNotice) { last = i; } });
  if (last < 0 || (last === response.length-1 && !terminalNotice && !response.some(r => r.errorText !== undefined))) { return; }
  const folded: TimelinePart[] = [];
  const visible: TimelinePart[] = [];
  response.forEach((r,i) => {
    const attention = r.errorText !== undefined || requiresAction(r) ||
      r.desktopOnly || (r.plainText !== undefined && group[r.source-groupStart]?.status === 'error');
    if (i <= last && !attention) { folded.push(r); } else { visible.push(r); }
  });
  if (!folded.length) { return; }
  // Earlier pages can change the first step while the disclosure is open.
  const key = 'process:' + response[response.length-1].key;
  const dates: number[] = [];
  const add = (s?: string): void => { const date = Date.parse(s ?? ''); if (Number.isFinite(date)) { dates.push(date); } };
  group.forEach(m => add(m.createdAt));
  response.forEach(r => { add(r.call?.state?.startedAt); add(r.call?.state?.finishedAt); });
  const seconds = dates.length ? Math.floor((Math.max(...dates)-Math.min(...dates))/1000) : 0;
  const duration = seconds >= 3600 ? Math.floor(seconds/3600) + '小时 ' + Math.floor(seconds/60)%60 + '分钟' :
    seconds >= 60 ? Math.floor(seconds/60) + '分钟 ' + seconds%60 + '秒' : seconds + '秒';
  rows.length = first;
  rows.push({key,source:folded[0].source,showActivity:false,processTitle:translate(seconds ? (terminalNotice ? '执行过程 · ' : '耗时 ') + duration : '执行过程')});
  if (expanded.includes(key)) { folded.forEach(r => { r.folded = true; rows.push(r); }); }
  visible.forEach(r => rows.push(r));
}

export function timelineParts(messages: ToolMessage[], states: ToolState[], expanded?: string[],
  translate:TimelineTranslation = (source:string) => source,run?:DesktopRun,language:string = 'zh-Hans',hasTerminalNotice:boolean = false): TimelinePart[] {
  const rows: TimelinePart[] = [];
  const calls = new Map<string, ToolCall>();
  const byId = new Map<string, ToolState>();
  states.forEach((s: ToolState) => { byId.set(s.toolCallId, s); });
  const order = (m:ToolMessage, index:number): string => ((m.displayOrdinal ?? m.ordinal) || String(index)).replace(/^0+(?=\d)/,'');
  const later = (a:string,b:string): boolean => a.length === b.length ? a > b : a.length > b.length;
  let lastUser = -1;
  messages.forEach((m,index) => {
    if (m.role === 'user' && (lastUser < 0 || later(order(m,index),order(messages[lastUser],lastUser)))) { lastUser = index; }
  });
  const files = new Map<string, Artifact>();
  let fileRow: TimelinePart | undefined = undefined;
  let replyText = '';
  let start = 0;
  let rowStart = 0;
  const finishFiles = (end: number): void => {
    if (fileRow) {
      fileRow.artifacts = Array.from(files.values());
      const names = fileRow.artifacts.map(file => file.name || '').filter(name => !!name);
      const images = generatedImageNames(fileRow.artifacts);
      // Notices can precede publication by several messages. Clean only the completed group of rows.
      for (let i = rows.length - 1; i >= rowStart; i--) {
        const row = rows[i];
        const role = messages[row.source].role;
        if (role === 'assistant') row.displayedFileNames = names;
        if (!images.size || role === 'user' || row.pending) continue;
        if (row.notice && isImageDeliveryNotice(row.notice, images)) {
          rows.splice(i, 1);
        } else if (row.text && role === 'assistant') {
          row.text = withoutImageMediaLines(row.text, images);
          if (!row.text.trim() && !row.showActivity) rows.splice(i, 1);
        }
      }
      files.clear();
    }
    const group = messages.slice(start,end);
    const matchesRun = !!run?.id && group.some(m => m.role !== 'user' && m.runId === run.id);
    const finished = !!run && terminalRunStatuses.includes(run.status || '');
    const current = end > lastUser && (!run?.id || !currentRun || currentRun === run.id);
    const active = current && !finished && !run?.awaitingInput &&
      (group.some(m => m.status === 'streaming') || matchesRun && !!run?.status);
    calls.forEach(call => {
      const status = call.state?.status;
      const running = status ? runningToolStatuses.includes(status) :
        !!call.input && !call.output && (matchesRun || call.active);
      call.active = running && (expanded === undefined || active);
    });
    if (expanded) {
      // Keep the progress indicator on the last visible step, including gaps between streamed messages.
      const last = rows[rows.length-1];
      if (active && last?.showActivity && last.plainText === '' && !last.pending &&
          rows.slice(rowStart).some(row => row.call || row.thought !== undefined)) rows.pop();
      if (!active) foldProcess(rows,rowStart,group,start,expanded,translate,current && matchesRun && hasTerminalNotice);
      groupActivity(rows,rowStart,active,expanded,translate,language);
    }
    if (fileRow) { fileRow.text = replyText; rows.push(fileRow); }
    const owner = active ? -1 : footerOwner(group);
    if (owner >= 0 && rows.length) { rows[rows.length-1].footerSource = start + owner; }
    const live = active && end === messages.length && (!run?.status || liveRunStatuses.includes(run.status)) &&
      !pendingDecision(run?.id ?? currentRun, states) && !rows.slice(rowStart).some(requiresAction);
    for (let i = rowStart; i < rows.length; i++) {
      const row = rows[i];
      if (messages[row.source]?.role === 'user') continue;
      row.responseStart = start;
      if (expanded) row.showActivity = live && i === rows.length-1 && row.errorText === undefined;
    }
    rowStart = rows.length;
    start = end;
    calls.clear();
    fileRow = undefined; replyText = '';
  };
  let currentRun: string | undefined = undefined;
  messages.forEach((message: ToolMessage, source: number) => {
    if (message.type === 'reference') {
      finishFiles(source);
      currentRun = undefined;
      rows.push({key:'message:'+message.messageId+':reference:'+message.revision,source,reference:true,showActivity:false});
      start = source+1; rowStart = rows.length;
      return;
    }
    const blocks = message.blocks ?? [];
    if (message.role === 'user' || (currentRun && message.runId && message.runId !== currentRun)) {
      finishFiles(source); currentRun = undefined;
    }
    if (message.runId) { currentRun = message.runId; }
    // Older desktop versions sent raw tool output in the preview.
    const desktopOnly = message.contentState === 'desktop_only';
    if (message.role === 'tool' && (desktopOnly || blocks.length === 0)) { return; }
    if (message.role === 'assistant') {
      replyText += '\n' + (message.text || blocks.filter((b: ToolBlock) => b.type === 'text' || b.type === 'markdown').map((b: ToolBlock) => b.text ?? '').join('\n'));
    }
    const hasFiles = message.role !== 'user' && blocks.some((b: ToolBlock) => b.type === 'artifact');
    const hasNotices = blocks.some(b => b.type === 'notice');
    const streaming = message.status === 'streaming' && source >= lastUser && !run?.awaitingInput &&
      (!run?.id || !message.runId || message.runId === run.id) && !terminalRunStatuses.includes(run?.status || '');
    const base = 'message:' + message.messageId;
    if (message.role !== 'user' && desktopOnly) {
      const body = message.text?.trim() ? message.text : blocks.map(b => b.text ?? '').filter(Boolean).join('\n');
      rows.push({key:base + ':desktop',source,showActivity:streaming,desktopOnly:true,
        plainText:message.preview?.trim() ? message.preview : body.trim() ? body : translate('暂无可显示的内容'),desktopHint:translate('完整内容请在电脑查看')});
      return;
    }
    if (message.role !== 'user' && blocks.length === 0 &&
      (message.preview !== undefined || message.contentUnavailableReason !== undefined || !message.text?.trim())) {
      const hint = message.contentUnavailableReason === 'CONTENT_LIMIT_EXCEEDED' ? translate('回复内容超过同步限制，请在电脑查看') :
        message.contentUnavailableReason ? translate('完整回复暂不可用，请在电脑查看') : undefined;
      rows.push({key:base + ':empty',source,showActivity:streaming,
        plainText:streaming ? '' : message.preview?.trim() ? message.preview : translate('暂无可显示内容'),
        desktopHint:streaming ? undefined : hint});
      return;
    }
    if (message.role === 'user' || blocks.length === 0) {
      rows.push({key:base,source,showActivity:streaming});
      return;
    }
    blocks.forEach((block: ToolBlock, index: number) => {
      const pending:ReplyBlockRequest[]|undefined = block.contentRef ?
        [{message:message.messageId,block,key:blockContentKey(message.messageId,block)}] : undefined;
      if (hasFiles && block.type === 'artifact') { return; }
      if (block.type === 'notice') {
        const notice = noticeText(block,translate);
        if (notice.trim() || pending) {
          rows.push({key:base + ':notice:' + (block.blockId ?? String(index)),source,notice,pending,
            compaction:compaction(block),processNotice:(block.displayKind ?? block.display?.kind) === 'model_reconnect' || (compaction(block) && !manualNotice(block)),showActivity:false});
        }
        return;
      }
      if (block.type === 'attachment') {
        rows.push({key:base + ':attachment:' + (block.blockId ?? block.id ?? String(index)), source, attachment:block, showActivity:false});
        return;
      }
      if (block.type === 'thinking') {
        rows.push({ key: base + ':thinking:' + (block.blockId ?? block.id ?? String(index)),
          pending,source: source, thought: block.text ?? '', thinkingLive: streaming, showActivity: false });
        return;
      }
      if (block.type !== 'tool_input' && block.type !== 'tool_output') {
        if (block.type === 'tool') { return; }
        const key = base + ':' + block.type + ':' + (block.blockId ?? block.id ?? String(index));
        if (block.type === 'error') {
          const historical = lastUser >= 0 && later(order(messages[lastUser],lastUser),order(message,source)) &&
            (!message.runId || message.runId !== messages[lastUser].runId);
          rows.push({key,source,pending,errorText:block.text ?? '',historical,showActivity:false});
        } else if (block.type === 'text' || block.type === 'markdown') {
          if (pending || block.text?.trim() && block.text.trim() !== '请升级 App 查看完整内容') {
            rows.push({key,source,pending,text:block.text ?? '',literalBody:block.type === 'text',showActivity:false});
          }
        } else {
          rows.push({key,source,unsupported:true,showActivity:false});
        }
        return;
      }
      const key = block.toolCallId ? 'call:' + block.toolCallId : base + ':block:' + (block.blockId ?? String(index));
      let call = calls.get(key);
      if (!call) {
        call = { state: byId.get(block.toolCallId ?? ''), active: false };
        calls.set(key, call);
        rows.push({ key: key, source: source, call: call, showActivity: false });
      }
      if (pending) call.pending = (call.pending ?? []).concat(pending);
      if (block.type === 'tool_input') { call.input = block; } else { call.output = block; }
      call.active = call.active || streaming;
    });
    if (message.text && !hasNotices && blocks.every(b => ['artifact','attachment','thinking','tool_input','tool_output'].includes(b.type)) &&
        (message.role === 'assistant' && !blocks.some(b => b.text === message.text) ||
          blocks.every(b => b.type === 'artifact' || b.type === 'attachment'))) {
      rows.push({key:base + ':body',source,text:message.text,showActivity:false});
    }
    if (hasFiles) {
      blocks.forEach((b: ToolBlock, i: number) => {
        if (b.type !== 'artifact') { return; }
        const id = b.artifactId || b.blockId || base + ':' + i;
        const previous = files.get(id);
        // Keep the first position but prefer the published block over a promoted placeholder.
        if (!previous || replacesImagePlaceholder(previous, b)) {
          files.set(id, b);
        }
      });
      if (!fileRow) fileRow = { key: base + ':files', source, showActivity: false };
    }
    if (!expanded && streaming && message.role === 'assistant' && source === messages.length-1) {
      if (rows.length && rows[rows.length - 1].source === source && rows[rows.length - 1].errorText === undefined && !rows[rows.length - 1].unsupported && !rows[rows.length - 1].notice && !rows[rows.length - 1].attachment && !rows[rows.length - 1].call && rows[rows.length - 1].thought === undefined) {
        rows[rows.length - 1].showActivity = true;
      } else {
        rows.push({ key: base + ':activity', source: source, text: '', showActivity: true });
      }
    }
  });
  finishFiles(messages.length);
  // Only the trailing thinking step has a live preview. A later answer or tool closes that phase.
  let atTail = true;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.thought !== undefined) { row.thinkingLive = atTail && row.thinkingLive; }
    if (row.text !== '' || row.call || row.thought !== undefined) { atTail = false; }
  }
  return rows;
}

function fields(source: string): Record<string, Object> {
  try {
    const value = JSON.parse(source) as Record<string, Object>;
    if (value && typeof value === 'object' && !Array.isArray(value)) { return value; }
  } catch { /* Use the empty field set below. */ }
  return {};
}
function field(obj: Record<string, Object>, keys: string[]): string {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) { return v.trim(); }
  }
  return '';
}

function toolName(call: ToolCall): string {
  return call.input?.toolName?.trim() || call.state?.name?.trim() || call.output?.toolName?.trim() || 'Tool';
}

export interface ToolFileChange { before?:string; after:string }
export interface ToolFileDiff {
  changes:ToolFileChange[];
  added:number;
  removed:number;
  lines:number;
}

// Unlike a path or title, an empty string is a valid side of an edit.
function editText(row:Record<string,Object>,keys:string[]):string | undefined {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function matchingLines(before:string[],after:string[]):number {
  if (before.length * after.length <= 500000) {
    const row = new Int32Array(after.length+1);
    for (const oldLine of before) {
      let diagonal = 0;
      for (let j=0;j<after.length;j++) {
        const previous = row[j+1];
        row[j+1] = oldLine === after[j] ? diagonal+1 : Math.max(row[j],previous);
        diagonal = previous;
      }
    }
    return row[after.length];
  }
  // Bound large comparisons like Android, preferring a removed line on ties.
  let i=0, j=0, common=0;
  while (i<before.length && j<after.length) {
    if (before[i]===after[j]) { common++; i++; j++; continue; }
    let found = false;
    for (let d=1;d<=10;d++) {
      if (i+d<before.length && before[i+d]===after[j]) { i+=d; found=true; break; }
      if (j+d<after.length && after[j+d]===before[i]) { j+=d; found=true; break; }
    }
    if (!found) { i++; j++; }
  }
  return common;
}

export function toolFileDiff(call:ToolCall):ToolFileDiff | undefined {
  if (call.input?.type !== 'tool_input' || !call.input.text) return undefined;
  const name = toolName(call).toLowerCase().replace(/[\s_]/g,'');
  if (!['edit','editfile','multiedit','write','writefile'].includes(name)) return undefined;
  const input = fields(call.input.text);
  const changes:ToolFileChange[] = [];
  if (name==='write' || name==='writefile') {
    if (typeof input.content==='string' && input.content.length) changes.push({after:input.content});
  } else {
    const rows = Array.isArray(input.edits) ? input.edits as Record<string,Object>[] : [input];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const before = editText(row,['old_string','oldText','old_text']);
      const after = editText(row,['new_string','newText','new_text']);
      if (before!==undefined && after!==undefined && before!==after) changes.push({before,after});
    }
  }
  if (!changes.length) return undefined;
  let added=0, removed=0, lines=0;
  for (const change of changes) {
    const before = change.before === undefined ? [] : change.before.split('\n');
    const after = change.after.split('\n');
    const common = matchingLines(before,after);
    added += after.length-common;
    removed += before.length-common;
    // Empty sides count toward the diff but occupy no space in Unified mode.
    lines += (change.before ? before.length : 0) + (change.after ? after.length : 0);
  }
  return {changes,added,removed,lines};
}

export function toolDiffHeight(diff:ToolFileDiff,lineHeight:number):number {
  return Math.min(260,Math.max(80,diff.lines*lineHeight+diff.changes.length*24+(diff.changes.length-1)*8+2));
}

const pathKeys = ['file_path','path','filePath','target_file','targetFile'];
export function callTitle(call:ToolCall,language:string = 'zh-Hans'):string {
  const english = language === 'en';
  const raw = toolName(call);
  const name = raw.toLowerCase().replace(/[\s_]/g,'');
  const obj = fields(call.input?.text ?? '');
  const live = call.active;
  if (['exec','bash','shell'].includes(name)) {
    return field(obj,['description']).trim().replace(/\s+/g,' ').slice(0,80) || (english ? (live ? 'Running a command' : 'Ran a command') : (live ? '正在运行命令' : '运行了命令'));
  }
  if (['read','readfile','write','writefile','edit','editfile','multiedit'].includes(name)) {
    const verb = name.startsWith('read') ? '读取' : name.startsWith('write') ? '写入' : '修改';
    const path = (field(obj,pathKeys) || field(obj,['content']).split('\n')[0].slice(0,120)).replace(/\\/g,'/').split('/').pop()?.split('\n')[0].trim();
    if (english) {
      const action = verb === '读取' ? (live ? 'Reading' : 'Read') : verb === '写入' ? (live ? 'Writing' : 'Wrote') : (live ? 'Editing' : 'Edited');
      return action + ' ' + (path ? path.slice(0,96) : 'a file');
    }
    return (live ? '正在' + verb : verb + '了') + (path ? ' ' + path.slice(0,96) : '文件');
  }
  if (['websearch','searchweb'].includes(name) || (raw.includes('__') && raw.split('__').pop()?.toLowerCase().replace(/[\s_]/g,'').includes('search'))) {
    let query = field(obj,['query','q','searchQuery','keyword','keywords']);
    if (!query && Array.isArray(obj['queries'])) {
      const terms:string[] = [];
      for (const term of obj['queries'] as Object[]) {
        if (typeof term === 'string' && term.trim()) terms.push(term.trim());
      }
      query = terms.join(' / ');
    }
    query = query.replace(/\s+/g,' ');
    const characters = Array.from(query);
    if (characters.length > 40) query = characters.slice(0,37).join('') + '...';
    if (query) { return english ? (live ? 'Searching "' : 'Searched "')+query+'"' : (live ? '正在搜索「' : '搜索了「') + query + '」'; }
  }
  if (['webfetch','fetch','fetchurl','fetchpage'].includes(name)) {
    const url = field(obj,['url']);
    const authority = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/?#@]*@)?(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([0-9]+))?(?=[/?#]|$)/i.exec(url);
    let target = url.slice(0,40);
    if (authority) {
      const scheme = authority[1].toLowerCase();
      const port = authority[3] ? Number(authority[3]) : -1;
      const standard = scheme === 'https' && port === 443 || scheme === 'http' && port === 80;
      target = authority[2].toLowerCase() + (port >= 0 && !standard ? ':' + port : '');
    }
    if (english) return (live ? 'Reading ' : 'Read ')+(target || 'a web page');
    return (live ? '正在读取网页' : '读取了网页') + (target ? ' ' + target : '');
  }
  if (['progresscard','updateplan','todowrite'].includes(name)) {
    if (live) { return english ? 'Updating the task list' : '正在更新任务清单'; }
    const todo = name === 'todowrite';
    const steps = obj[todo ? 'todos' : 'plan'];
    if (Array.isArray(steps)) {
      const valid = (steps as Record<string, Object>[]).filter((step: Record<string, Object>) =>
        step && typeof step === 'object' && (todo || !!field(step,['step','content','title'])));
      if (valid.length) {
        const count = valid.filter((step: Record<string, Object>) => field(step,['status']).trim().toLowerCase() === 'completed').length;
        return (english ? 'Updated progress ' : '更新了任务进度 ') + count + '/' + valid.length;
      }
    }
    return english ? 'Updated progress' : '更新了任务进度';
  }
  if (name === 'process') {
    const output = ['poll','log','list'].includes(field(obj,['action']).toLowerCase());
    if (english) return output ? (live ? 'Waiting for command output' : 'Checked command output') :
      (live ? 'Managing a background command' : 'Managed a background command');
    return output ?
      (live ? '正在等待命令输出' : '查看了命令输出') : (live ? '正在操作后台命令' : '操作了后台命令');
  }
  if (['image','viewimage'].includes(name)) {
    const paths = obj['paths'];
    const files: string[] = Array.isArray(paths) ? (paths as string[]).filter((v: string) => typeof v === 'string' && !!v.trim()) :
      [field(obj,['path','file_path','filePath','url'])].filter((v: string) => !!v);
    if (english) {
      const target = files.length > 1 ? String(files.length)+' images' : files[0]?.replace(/\\/g,'/').split('/').pop() || 'an image';
      return (live ? 'Viewing ' : 'Viewed ')+target;
    }
    const verb = live ? '正在查看' : '查看了';
    return files.length > 1 ? verb + ' ' + files.length + ' 张图片' :
      verb + '图片' + (files.length ? ' ' + files[0].replace(/\\/g,'/').split('/').pop() : '');
  }
  if (name === 'sessionsyield') { return english ? 'Waiting for subagents' : (live ? '正在等待子 Agent 完成' : '等待子 Agent 完成'); }
  if (name === 'sessionsspawn') { return english ? (live ? 'Starting a subagent' : 'Started a subagent') : (live ? '正在启动子 Agent' : '启动了子 Agent'); }
  if (name === 'lobsteraiimagegenerate' || name === 'lobsteraivideogenerate') {
    const medium = name === 'lobsteraiimagegenerate' ? '图片' : '视频';
    if (!live) return english ? (medium === '图片' ? 'Generated an image' : 'Generated a video') : '生成了' + medium;
    if (field(obj,['action']) === 'status' && typeof obj['taskId'] === 'string') return english ? (medium === '图片' ? 'Generating image...' : 'Generating video...') : medium + '生成中...';
  }
  const display = name === 'cron' ? 'Cron' : raw.includes('__') ? (raw.split('__').pop() || raw).replace(/[_-]+/g,' ') : raw;
  return (english ? (live ? 'Using ' : 'Used ') : (live ? '正在使用 ' : '使用了 ')) + display;
}

export function callDetail(call: ToolCall, output: boolean): string {
  const text = output ? (call.output?.text || call.state?.error || '') : call.input?.text ?? '';
  const obj = fields(text);
  if (!Object.keys(obj).length) { return text; }
  if (output) {
    for (const key of ['result','output','message','text']) {
      const value = obj[key];
      if (value !== undefined && value !== null && value !== '') {
        return typeof value === 'string' ? value : JSON.stringify(value,null,2);
      }
    }
  } else {
    const name = toolName(call).toLowerCase().replace(/[\s_]/g,'');
    const keys = ['exec','execcommand','bash','shell'].includes(name) ? ['command','cmd','script'] :
      ['read','readfile','write','writefile','edit','editfile','multiedit'].includes(name) ? pathKeys : [];
    const picked = field(obj,keys);
    if (picked) { return picked; }
  }
  return JSON.stringify(obj,null,2);
}

export function callStatus(call:ToolCall,language:string = 'zh-Hans'):string {
  const english = language === 'en';
  switch (call.state?.status) {
    case 'failed': return english ? 'Failed' : '执行失败';
    case 'cancelled': return english ? 'Cancelled' : '已取消';
    case 'waiting_user': return english ? 'Waiting for your answer' : '待回答';
    case 'waiting_approval': return english ? 'Awaiting approval' : '待审批';
    case 'succeeded': return english ? 'Completed' : '已完成';
    case 'unavailable': return english ? 'Status unavailable' : '状态不可用';
  }
  if (english) return call.active ? 'Running…' : call.output ? 'Completed' : 'No output yet';
  return call.active ? '执行中…' : call.output ? '已完成' : '暂无执行结果';
}
