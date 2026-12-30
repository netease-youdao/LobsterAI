import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { analyzeCommandDanger,CommandDangerReason } from '../../../common/commandDanger';
import { type ApprovalDecisionOptions, type ApprovalReconcileOptions, RemoteApprovalBytes, type RemoteInteractionConfiguration } from '../../../shared/cowork/approval';
import { DshOpsAction, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import { parseRemoteQuestionItems, type QuestionAnswers, type QuestionDecisionOptions, type QuestionStatus, type RemoteQuestionItem, RemoteQuestionStatus } from '../../../shared/remote/questions';
import { t } from '../../i18n';
import { sameOwner } from '../../remote/canonical';
import { type QuestionRegistration, RemoteQuestionService } from '../../remote/remoteQuestionService';
import type { RemoteStore } from '../../remote/remoteStore';
import { hasUnmaskedReplyText } from '../../remote/remoteTextRedaction';
import { ApprovalDecisionService } from '../agentEngine/approvalDecisionService';
import type { DshAdapterSessionRecord } from '../agentEngine/dshRuntimeAdapter';
import { describeExecApproval } from '../agentEngine/openclawApprovalAdapters';
import type { CoworkRuntimeEvents, PermissionRequest, PermissionResult } from '../agentEngine/types';
import type { DshApprovalCallContext } from './dshHostManager';
import type { DshRemoteTurnEvidence } from './dshRemoteTurnEvidence';
import { isDshTransportError } from './dshTurnRecovery';
import { type DshTypertClient, type DshWaterfallEvent, type DshWaterfallOutcome,DshWaterfallReceipt } from './dshTypertClient';

type NativeReceipt = { owner: RemoteOwner; submissionId: string; eventId: string; sessionId: string; outcomeHash: string };
type LiveDecision = {
  nativeApproval?: DshApprovalCallContext | null;
  event: DshWaterfallEvent; request: PermissionRequest; sessionId: string;
  resolve: (outcome: DshWaterfallOutcome) => void;
};
type Deps = {
  remote: RemoteStore;
  currentOwner: () => RemoteOwner | null;
  getSession: (id: string) => DshAdapterSessionRecord | null | undefined;
  evidence: DshRemoteTurnEvidence;
  isCurrentTurn: (sessionId: string, requestId: string) => boolean;
  client: () => DshTypertClient | null;
  ready: () => boolean;
  emit: <K extends keyof CoworkRuntimeEvents>(event: K, ...args: Parameters<CoworkRuntimeEvents[K]>) => void;
};
const REMOTE_INTERACTION_TTL_MS = 60 * 60_000;
// Leave room for IDs, title, digest and final resolution after JSON escaping.
const APPROVAL_METADATA_BYTES = 2 * 1024;
const CANONICAL_QUESTION_ID = /^[a-z][a-z0-9_]*$/u;
const receiptKey = (id: string) => `dshDecisionReceipt:${id}`;

function normalizeDshQuestionItems(raw: unknown[]): {
  items: RemoteQuestionItem[];
  rawIdByWireId: Map<string, string>;
  wireIdByRawId: Map<string, string>;
} | null {
  const records: Array<{ raw: Record<string, unknown>; rawId: string }> = [];
  const rawIds = new Set<string>();
  const reservedWireIds = new Set<string>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const q = entry as Record<string, unknown>;
    if (q.intent || q.isSecret || q.secretStore !== undefined || q.inputType === 'password') return null;
    const candidateId = typeof q.id === 'string' && q.id.trim()
      ? q.id
      : typeof q.questionId === 'string' && q.questionId.trim()
        ? q.questionId
        : null;
    if (!candidateId || rawIds.has(candidateId)) return null;
    rawIds.add(candidateId);
    if (CANONICAL_QUESTION_ID.test(candidateId) && Buffer.byteLength(candidateId) <= 64) {
      reservedWireIds.add(candidateId);
    }
    records.push({ raw: q, rawId: candidateId });
  }

  const rawIdByWireId = new Map<string, string>();
  const wireIdByRawId = new Map<string, string>();
  const usedWireIds = new Set<string>(reservedWireIds);
  let fallbackIndex = 0;

  const candidates = records.map(({ raw: q, rawId }) => {
    let wireId: string;
    if (reservedWireIds.has(rawId)) {
      wireId = rawId;
    } else {
      while (usedWireIds.has(`q_${fallbackIndex}`)) fallbackIndex += 1;
      wireId = `q_${fallbackIndex}`;
      fallbackIndex += 1;
      usedWireIds.add(wireId);
    }
    rawIdByWireId.set(wireId, rawId);
    wireIdByRawId.set(rawId, wireId);
    const header = typeof q.header === 'string' && Buffer.byteLength(q.header) <= 80 ? q.header : '';
    const options = Array.isArray(q.options) ? q.options : [];
    return {
      ...q,
      questionId: wireId,
      header,
      options,
      multiSelect: q.multiSelect === true || q.multi_select === true,
      isOther: q.isOther !== false,
      allowSkip: q.allowSkip !== false,
    };
  });

  const items = parseRemoteQuestionItems(candidates);
  if (!items) return null;
  return { items, rawIdByWireId, wireIdByRawId };
}
const argumentsDigest = (context: DshApprovalCallContext) =>
  createHash('sha256').update(JSON.stringify([context.toolName, context.args, context.effectiveWorkdir])).digest('hex');

// Accept literal file operands and the shell's home shorthand, without evaluating a shell.
function homeOperand(word: string): string | undefined {
  const quoted = word.startsWith('"') || word.startsWith("'");
  if (quoted && word.at(-1) !== word[0]) return;
  const value = quoted ? word.slice(1, -1) : word;
  const home = homedir() + '/';
  let relative: string;
  if (value.startsWith(home)) relative = value.slice(home.length);
  else if (word[0] !== "'" && value.startsWith('$HOME/')) relative = value.slice(6);
  else if (!quoted && value.startsWith('~/')) relative = value.slice(2);
  else return;
  if (!relative || !/^[\p{L}\p{N} ._/-]+$/u.test(relative) || (!quoted && relative.includes(' '))
    || relative.split('/').some(part => part === '.' || part === '..') || relative.includes('//')) return;
  return relative;
}

const operand = `("[^"]+"|'[^']+'|[^ "';&]+)`;
const moveToTrash = new RegExp(
  `^(?:/bin/)?mv +(?:-- +)?${operand} +${operand}`
    + `(?: *&& *echo +OK)?(?: *(?:;|&&) *(?:/bin/)?ls +-l +${operand})? *$`, 'u');

// A conflict-handling move assigns two variables, optionally appends a timestamp,
// then lists matching siblings. Parse only these operations, including the output commands.
function describeTimestampedTrashMove(command: string) {
  const assignment = /^target=("[^"]+"); */u.exec(command);
  const source = assignment && homeOperand(assignment[1]);
  if (!source || path.dirname(source) !== 'Desktop') return;
  const { name, ext } = path.parse(source);
  if (!name || !/^\.[A-Za-z0-9]+$/u.test(ext)) return;
  const move = 'trash="$HOME/.Trash/$(basename "$target")"; if [ -e "$trash" ]; then '
    + 'trash="$HOME/.Trash/' + name + '-$(date +%H%M%S)' + ext + '"; fi; mv "$target" "$trash"';
  const body = command.slice(assignment[0].length);
  if (!body.startsWith(move)) return;
  const tail = body.slice(move.length);
  const reports = /^ *&& *echo +"[\p{L}\p{N} :：._-]*\$trash"; *ls +-l +(\S+) +2>\/dev\/null *\|\| *echo +"[\p{L}\p{N} .:：_-]+" *$/u.exec(tail);
  if (!reports || reports[1] !== homedir() + '/Desktop/*' + ext) return;
  return { title: t('remoteDecisionTrashTitle'), summary: t('remoteDecisionTrashTimestampSummary', {
    source: '~/' + source, extension: ext,
  }), remoteSafe: true };
}

// Publish the entire effect as a structured summary. Unrecognized shell operations
// retain the desktop prompt, which can display their full private arguments.
function describeTrashEscalation(args: Record<string, unknown>) {
  if (process.platform !== 'darwin' || args.sandbox_permissions !== DshPermissionPreset.FullAccess
    || typeof args.justification !== 'string' || typeof args.command !== 'string' || args.command.length > 2048
    || Object.keys(args).some(key => !['command', 'workdir', 'description', 'timeoutMs', 'sandbox_permissions', 'justification'].includes(key))) return;
  const command = args.command;
  if (/[\u0000-\u001f\u007f]/u.test(command)) return;
  const match = moveToTrash.exec(command);
  if (!match) return describeTimestampedTrashMove(command);
  const source = homeOperand(match[1]);
  const destination = homeOperand(match[2]);
  if (!source || source.endsWith('/') || source === '.Trash' || source.startsWith('.Trash/')) return;
  const target = '.Trash/' + path.basename(source);
  if (destination !== '.Trash/' && destination !== '.Trash' && destination !== target) return;
  if (match[3] && homeOperand(match[3]) !== target) return;
  return { title: t('remoteDecisionTrashTitle'), summary: t('remoteDecisionTrashSummary', { source: '~/' + source }), remoteSafe: true };
}

export const NativeFileTool = { Write: 'write', Edit: 'edit', ApplyPatch: 'apply_patch' } as const;
const NATIVE_FILE_TOOLS = new Set<string>(Object.values(NativeFileTool));
// Tabs and zero-width joiners have narrow exceptions in write and edit bodies only.
const ALWAYS_UNSAFE_DISPLAY_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const SENSITIVE_DISPLAY_PATTERN = /(?:password|passwd|secret|credential|api[_-]?key|access[_-]?token|authorization|cookie|bearer|private[ _-]key|:\/\/[^/\s]+@)/iu;

function isSensitiveDisplayText(text: string): boolean {
  return hasUnmaskedReplyText(text) || SENSITIVE_DISPLAY_PATTERN.test(text);
}

function isSafeRemoteDisplayText(text: string): boolean {
  return !ALWAYS_UNSAFE_DISPLAY_CHARS.test(text) && !/[\t\u200d]/u.test(text) && !isSensitiveDisplayText(text);
}

// Check the original text without allocating a second copy for each exception.
function hasUnsafeFileDisplayChars(text: string): boolean {
  if (ALWAYS_UNSAFE_DISPLAY_CHARS.test(text)) return true;
  // The first tab after non-indentation text is unsafe, even after spaces.
  if (text.includes('\t') && /[^ \t\n] *\t/u.test(text)) return true;
  if (!text.includes('\u200d')) return false;
  // Only try the full emoji sequence at pictographs. Any remaining joiner is unsafe.
  for (const match of text.matchAll(/(?=\p{Extended_Pictographic})\p{RGI_Emoji_ZWJ_Sequence}|\u200d/gv)) {
    if (match[0] === '\u200d') return true;
  }
  return false;
}

const DSH_TEMP_DIRECTORY = '.dsh-temp';
// scripts/pptx/delivery.ts creates a fresh directory with mkdtemp before writing the plan.
const PPT_WORK_DIRECTORY = /^\.ppt-work-[a-zA-Z0-9]{6}$/u;

function canShortenFilePreview(targetPath: string, workspace: string): boolean {
  const normalized = path.posix.normalize(targetPath.replace(/\\/g, '/'));
  if (/^\/(?:etc|System|Library|usr|bin|sbin|var|private\/etc)(?:\/|$)/u.test(normalized)) {
    return false;
  }
  const hidden = normalized.split('/').filter(segment => segment.startsWith('.') && segment !== '.' && segment !== '..');
  if (!hidden.length) return true;
  if (hidden.some(part => part !== DSH_TEMP_DIRECTORY && !PPT_WORK_DIRECTORY.test(part))) return false;

  // Only recognized scratch directories inside this workspace may have shortened previews.
  if (!path.isAbsolute(workspace) || targetPath.split(/[\\/]/u).includes('..')) return false;
  try {
    // DSH can use the canonical cwd while Cowork retains an alias such as /tmp.
    // Resolve only the trusted workspace root. Never follow links within it.
    let current = workspace;
    let relative = path.relative(current, targetPath);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      if (/^[\\/]{2}/u.test(workspace) || /^[\\/]{2}/u.test(targetPath)) return false;
      current = realpathSync.native(workspace);
      relative = path.relative(current, targetPath);
    }
    const parts = relative.split(path.sep);
    if (path.isAbsolute(relative) || parts[0] === '..' || parts.length < 2 || relative.includes(':')) return false;

    // Each PPT draft may create another work directory inside the previous one.
    // Require every hidden component to be inside this workspace.
    let pptIndex = -1;
    let recognized = 0;
    for (const [index, part] of parts.entries()) {
      if (!part.startsWith('.')) continue;
      if (PPT_WORK_DIRECTORY.test(part)) pptIndex = index;
      else if (index !== 0 || part !== DSH_TEMP_DIRECTORY) return false;
      recognized++;
    }
    if (recognized !== hidden.length || pptIndex === parts.length - 1) return false;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const stat = lstatSync(current, { throwIfNoEntry: false });
      // A missing leaf is expected, but the PPT work directory must already exist.
      if (!stat) return index > pptIndex;
      if (index === parts.length - 1) return stat.isFile() && stat.nlink === 1;
      if (!stat.isDirectory()) return false;
    }
  } catch {
    return false;
  }
  return false;
}

function truncateUtf8ToBytes(body: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  // Include the first omitted code point (up to two UTF-16 units) for the boundary check.
  const text = body.slice(0, maxBytes + 2);
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // The first omitted code unit can be inside a joined emoji or another grapheme.
  const cut = new Intl.Segmenter().segment(text).containing(low)?.index ?? 0;
  return text.slice(0, cut).trimEnd();
}

function formatBoundedFileSummary(
  prefix: string,
  targetLine: string,
  body: string,
  allowTruncation: () => boolean,
): string | undefined {
  const limit = RemoteApprovalBytes.LegacySummary;
  const header = `${prefix}\n${targetLine}`;
  if (!body) {
    return Buffer.byteLength(header, 'utf8') <= limit ? header : undefined;
  }
  if (body.length <= limit && Buffer.byteLength(header) + 2 + Buffer.byteLength(body) <= limit) {
    return `${header}\n\n${body}`;
  }
  if (!allowTruncation()) {
    return undefined;
  }
  const truncatedNote = t('remoteDecisionPreviewTruncated', { chars: String(body.length) });
  const overhead = Buffer.byteLength(`${header}\n\n\n${truncatedNote}`, 'utf8');
  const budget = limit - overhead;
  if (budget < 64) {
    return undefined;
  }
  const preview = truncateUtf8ToBytes(body, budget);
  if (!preview) {
    return undefined;
  }
  const summary = `${header}\n\n${preview}\n${truncatedNote}`;
  return Buffer.byteLength(summary, 'utf8') <= limit ? summary : undefined;
}

function formatEditDiffPreview(oldText: string, newText: string): string {
  const lines: string[] = [];
  for (const line of oldText.split('\n')) lines.push(`- ${line}`);
  for (const line of newText.split('\n')) lines.push(`+ ${line}`);
  return lines.join('\n');
}

function extractPatchTargets(patch: string, baseCwd: string): { targets: string[]; hasDeletion: boolean } {
  const targets: string[] = [];
  const seen = new Set<string>();
  let hasDeletion = false;
  for (const rawLine of patch.split('\n')) {
    const match = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/u.exec(rawLine.trim());
    if (!match) continue;
    if (match[1] === 'Delete File') hasDeletion = true;
    const rawTarget = match[2].trim();
    if (!rawTarget) continue;
    const resolved = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(baseCwd, rawTarget);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      targets.push(resolved);
    }
  }
  return { targets, hasDeletion };
}

// DSH canonicalizes the session directory, while Cowork may retain an alias such as /tmp on macOS.
function matchesDefaultBashDirectory(workdir: string, workspace: string): boolean {
  if (!path.isAbsolute(workspace)) return false;
  if (path.resolve(workdir) === path.resolve(workspace)) return true;
  // Do not probe a different UNC share synchronously during an approval.
  if (/^[\\/]{2}/u.test(workdir) || /^[\\/]{2}/u.test(workspace)) return false;
  try {
    return realpathSync.native(workdir) === realpathSync.native(workspace);
  } catch {
    return false;
  }
}

// A native shell request can be reviewed verbatim even when it has no compact
// operation description. Never present a truncated or redacted script as actionable.
function describeNativeScript(args: Record<string, unknown>, cwd: string, request: PermissionRequest, config: RemoteInteractionConfiguration) {
  const { requestId } = request;
  const command = args.command;
  const escalated = args.sandbox_permissions === DshPermissionPreset.FullAccess
    || args.sandbox_permissions === DshPermissionPreset.WorkspaceWrite;
  const summaryLimit = config.extendedApprovals ? RemoteApprovalBytes.Summary : RemoteApprovalBytes.LegacySummary;
  const recordLimit = config.extendedApprovals ? RemoteApprovalBytes.Record : RemoteApprovalBytes.LegacyRecord;
  if (typeof command !== 'string'
    || Object.keys(args).some(key => !['command', 'description', 'timeoutMs', 'workdir', 'sandbox_permissions', 'justification'].includes(key))
    || (args.sandbox_permissions !== undefined && !escalated)) return;
  const header = t(escalated ? 'remoteDecisionEscalatedScript' : 'remoteDecisionRunScript') + '\n' + cwd + '\n\n';
  const summaryBytes = Buffer.byteLength(header) + Buffer.byteLength(command);
  if (summaryBytes > summaryLimit) {
    console.debug('[DshRemoteInteractions] Script exceeds approval summary limit', { requestId, summaryBytes, summaryLimit });
    return;
  }
  if (!command.trim()) return;
  const summary = header + command;
  const encodedBytes = Buffer.byteLength(JSON.stringify(summary));
  if (encodedBytes + APPROVAL_METADATA_BYTES > recordLimit) {
    console.debug('[DshRemoteInteractions] Escaped script exceeds approval budget', { requestId, encodedBytes, recordLimit });
    return;
  }
  const display = [cwd, command].join('\n');
  if (!isSafeRemoteDisplayText(request.toolName === 'pwsh' ? display.replace(/\r\n/g, '\n') : display)) {
    console.debug('[DshRemoteInteractions] Script failed remote display checks', { requestId, summaryBytes });
    return;
  }
  const danger = analyzeCommandDanger(command);
  const deletion = danger.reason === CommandDangerReason.FileDelete || danger.reason === CommandDangerReason.RecursiveDelete;
  const title = t(deletion ? 'remoteDecisionDeleteScriptTitle' : 'remoteDecisionScriptTitle');
  return { title, summary, remoteSafe: true };
}

// Native filesystem mutation tools (`write`, `edit`, `apply_patch`) can request
// sandbox escalation when targeting paths outside the workspace or under read-only mode.
function describeNativeFileOperation(request: PermissionRequest, args: Record<string, unknown>, baseCwd: string, workspace: string) {
  const { requestId, toolName } = request;
  const escalated = args.sandbox_permissions === DshPermissionPreset.FullAccess
    || args.sandbox_permissions === DshPermissionPreset.WorkspaceWrite;
  if (args.sandbox_permissions !== undefined && !escalated) {
    console.debug('[DshRemoteInteractions] Unsupported file approval permissions', { requestId });
    return;
  }

  if (toolName === NativeFileTool.Write) {
    if (typeof args.file_path !== 'string' || !args.file_path.trim()
      || typeof args.content !== 'string'
      || Object.keys(args).some(key => !['file_path', 'content', 'sandbox_permissions', 'justification'].includes(key))) {
      console.debug('[DshRemoteInteractions] Unsupported write arguments', { requestId });
      return;
    }
    const targetPath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.resolve(baseCwd, args.file_path);
    const normalizedContent = args.content.replace(/\r\n/g, '\n');
    if (!isSafeRemoteDisplayText(targetPath)) {
      console.debug('[DshRemoteInteractions] Write target failed remote display checks', { requestId });
      return;
    }
    if (hasUnsafeFileDisplayChars(normalizedContent)) {
      console.debug('[DshRemoteInteractions] Write contains unsafe display characters', { requestId });
      return;
    }
    if (isSensitiveDisplayText(normalizedContent)) {
      console.debug('[DshRemoteInteractions] Write failed remote privacy checks', { requestId });
      return;
    }
    const title = t('remoteDecisionFileWriteTitle');
    const prefix = t(escalated ? 'remoteDecisionEscalatedFileWrite' : 'remoteDecisionFileWrite');
    const summary = formatBoundedFileSummary(
      prefix,
      targetPath,
      normalizedContent,
      () => canShortenFilePreview(targetPath, workspace),
    );
    if (!summary) console.debug('[DshRemoteInteractions] Write preview cannot be shortened safely', {
      requestId, contentChars: normalizedContent.length,
      pptWorkDirectory: targetPath.split(/[\\/]/u).some(part => PPT_WORK_DIRECTORY.test(part)),
    });
    return summary ? { title, summary, remoteSafe: true } : undefined;
  }

  if (toolName === NativeFileTool.Edit) {
    if (typeof args.file_path !== 'string' || !args.file_path.trim()
      || typeof args.old_string !== 'string'
      || typeof args.new_string !== 'string'
      || (args.replace_all !== undefined && typeof args.replace_all !== 'boolean')
      || Object.keys(args).some(key => !['file_path', 'old_string', 'new_string', 'replace_all', 'sandbox_permissions', 'justification'].includes(key))) {
      return;
    }
    const targetPath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.resolve(baseCwd, args.file_path);
    const oldNorm = args.old_string.replace(/\r\n/g, '\n');
    const newNorm = args.new_string.replace(/\r\n/g, '\n');
    if (!isSafeRemoteDisplayText(targetPath)
      || hasUnsafeFileDisplayChars(oldNorm) || hasUnsafeFileDisplayChars(newNorm)
      || isSensitiveDisplayText(oldNorm) || isSensitiveDisplayText(newNorm)) {
      console.debug('[DshRemoteInteractions] Edit failed remote display checks', { requestId });
      return;
    }
    const diffPreview = formatEditDiffPreview(oldNorm, newNorm);
    const title = t('remoteDecisionFileEditTitle');
    const prefix = t(escalated ? 'remoteDecisionEscalatedFileEdit' : 'remoteDecisionFileEdit');
    const summary = formatBoundedFileSummary(
      prefix,
      targetPath,
      diffPreview,
      () => canShortenFilePreview(targetPath, workspace),
    );
    return summary ? { title, summary, remoteSafe: true } : undefined;
  }

  if (toolName === NativeFileTool.ApplyPatch) {
    if (typeof args.input !== 'string' || !args.input.trim()
      || Object.keys(args).some(key => !['input', 'sandbox_permissions', 'justification'].includes(key))) {
      return;
    }
    const normalizedPatch = args.input.replace(/\r\n/g, '\n');
    const { targets, hasDeletion } = extractPatchTargets(normalizedPatch, baseCwd);
    const targetLine = targets.length > 0 ? targets.join(', ') : baseCwd;
    if (!isSafeRemoteDisplayText(targetLine) || !isSafeRemoteDisplayText(normalizedPatch)) {
      return;
    }
    const allowTruncation = () => !hasDeletion && targets.every(target => canShortenFilePreview(target, workspace));
    const title = t('remoteDecisionApplyPatchTitle');
    const prefix = t(escalated ? 'remoteDecisionEscalatedApplyPatch' : 'remoteDecisionApplyPatch');
    const summary = formatBoundedFileSummary(prefix, targetLine, normalizedPatch, allowTruncation);
    return summary ? { title, summary, remoteSafe: true } : undefined;
  }

  return undefined;
}

// Keep pending questions registered locally across protocol downgrades. Publication
// and mobile submission still require the negotiated question capability.
export function canRegisterDshInteraction(config: RemoteInteractionConfiguration, kind: 'approval' | 'user-questions'): boolean {
  return config.enabled || (kind === 'user-questions' ? config.questionsEnabled : config.syncOnlyApprovals === true);
}

export class DshRemoteInteractions {
  readonly questions: RemoteQuestionService;
  readonly approvals: ApprovalDecisionService;
  private readonly live = new Map<string, LiveDecision & {
    rootRequestId: string;
    runId: string;
    owner: RemoteOwner;
    question: boolean;
    wireIdByRawId?: Map<string, string>;
  }>();
  private configuration: RemoteInteractionConfiguration = { enabled: false, projectionSupported: false, questionsEnabled: false };

  constructor(private readonly deps: Deps) {
    const binding = (id: string) => {
      const turn = deps.evidence.binding(id), session = deps.getSession(id);
      const owner = deps.remote.owner(id);
      if (!turn || !session || !deps.isCurrentTurn(id, turn.runId) || !sameOwner(owner, deps.currentOwner())) return null;
      return { runId: turn.remoteRunId, owner, agentId: session.agentId ?? 'main', cwd: session.cwd };
    };
    this.questions = new RemoteQuestionService(deps.remote, binding);
    this.approvals = new ApprovalDecisionService({
      persistence: deps.remote, getGateway: () => null,
      getBinding: id => { const identity = binding(id); return identity ? { runId: identity.runId, identity } : null; },
      native: {
        ready: deps.ready,
        isLive: id => {
          const live = this.live.get(id);
          return Boolean(live && !live.event.signal.aborted);
        },
        dispatch: (id, decision, submissionId) => this.deliver(id, submissionId, { kind: 'result', value: decision === 'deny' ? 'rejected' : 'allowed-once' }),
        reconcile: (id, submissionId) => this.reconcileReceipt(id, submissionId),
      },
      isPolicyCurrent: registration => {
        const pending = this.live.get(registration.pending.requestId);
        return !!pending?.nativeApproval && this.describe(pending).remoteSafe
          && argumentsDigest(pending.nativeApproval) === registration.rawRequest.argumentsDigest;
      },
      emitState: (id, state) => deps.emit('permissionState', id, state),
      emitResolved: (id, requestId) => deps.emit('permissionResolved', id, requestId),
      emitRequest: (id, request) => deps.emit('permissionRequest', id, request),
      emitError: (id, message) => deps.emit('error', id, message),
      continueSession: async () => { throw new Error('DSH waterfall decisions resume their own execution.'); },
      isSessionActive: () => false,
    });
  }

  configure(configuration: RemoteInteractionConfiguration): void {
    this.configuration = configuration;
    this.approvals.configure(configuration);
  }

  private describe(item: LiveDecision) {
    const session = this.deps.getSession(item.sessionId);
    const native = item.nativeApproval;
    const args = native?.args;
    const sessionTrusted = Boolean(
      native
      && item.request.toolName === native.toolName
      && native.nativeSessionId === item.event.agentId
      && native.coworkSessionId === item.sessionId
      && args
      && session,
    );
    if (NATIVE_FILE_TOOLS.has(item.request.toolName)) {
      const { requestId } = item.request;
      if (!sessionTrusted || !native?.fsArgumentsAttested || !args || !session) {
        console.debug('[DshRemoteInteractions] File approval lacks trusted session or arguments', { requestId });
      } else {
        const baseCwd = typeof native.effectiveWorkdir === 'string' && path.isAbsolute(native.effectiveWorkdir)
          ? native.effectiveWorkdir
          : session.cwd;
        if (path.isAbsolute(baseCwd)) {
          const fsDescription = describeNativeFileOperation(item.request, args, baseCwd, session.cwd);
          if (fsDescription) return fsDescription;
        } else {
          console.debug('[DshRemoteInteractions] File approval lacks absolute working directory', { requestId });
        }
      }
    }
    if (sessionTrusted && native?.toolName === 'pwsh' && args && native.pwshArgumentsAttested
      && typeof native.effectiveWorkdir === 'string' && path.isAbsolute(native.effectiveWorkdir)) {
      const script = describeNativeScript(args, native.effectiveWorkdir, item.request, this.configuration);
      if (script) return script;
    }
    // Only the pinned Bash tool can attest a default directory for this exact call.
    const workdir = args?.workdir === undefined ? native?.effectiveWorkdir : args.workdir;
    const trusted = sessionTrusted && native?.toolName === 'bash'
      && args && typeof args.command === 'string'
      && typeof workdir === 'string' && path.isAbsolute(workdir);
    if (trusted && native.bashArgumentsAttested && session && path.resolve(workdir) === path.resolve(session.cwd)) {
      const trash = describeTrashEscalation(args);
      if (trash) return trash;
    }
    const basic = trusted && Object.keys(args).every(key => ['command', 'workdir', 'description', 'timeoutMs'].includes(key));
    const description = describeExecApproval({ command: basic ? String(args.command) : undefined, cwd: basic ? workdir : null },
      session ? { cwd: session.cwd, name: path.basename(session.cwd) } : null, trusted ? native.workspaceDeletion : undefined);
    const explicitWorkdir = typeof args?.workdir === 'string' && path.isAbsolute(args.workdir);
    if (description.remoteSafe || !trusted || !native.bashArgumentsAttested || !session) return description;
    if (!explicitWorkdir && !matchesDefaultBashDirectory(workdir, session.cwd)) {
      console.debug('[DshRemoteInteractions] Default Bash directory could not be verified', { requestId: item.request.requestId });
      return description;
    }
    return describeNativeScript(args, workdir, item.request, this.configuration) ?? description;
  }

  register(item: LiveDecision, kind: 'approval' | 'user-questions', rootRequestId: string | undefined): boolean {
    const { event, request, sessionId } = item;
    if (!this.deps.ready() || !canRegisterDshInteraction(this.configuration, kind) || !rootRequestId || !event.confirmDelivery
      || event.signal.aborted || !request.toolUseId || !this.deps.isCurrentTurn(sessionId, rootRequestId)) return false;
    const binding = this.deps.evidence.binding(sessionId, rootRequestId);
    const owner = this.deps.remote.owner(sessionId);
    if (!binding || !owner || !sameOwner(owner, this.deps.currentOwner())) return false;
    const operation = { rootRequestId, nativeId: event.agentId, eventId: event.eventId, callId: request.toolUseId };
    const now = Date.now();
    let wireIdByRawId: Map<string, string> | undefined;
    if (kind === 'approval') {
      const description = this.describe(item);
      // A desktop-only decision still has a public, redacted approval card.
      // ApprovalDecisionService gates mobile submissions on the description's remoteSafe flag.
      const syncOnly = !this.configuration.enabled && this.configuration.syncOnlyApprovals;
      if (!this.configuration.projectionSupported && !syncOnly) return false;
      const state = this.approvals.register({
        pending: { requestId: request.requestId, sessionId, kind: 'exec', allowedDecisions: ['allow-once', 'deny'] },
        // The bound description is the complete validated operation; local raw args can contain credentials.
        permission: { ...request, toolInput: {} }, description,
        rawRequest: {
          ...operation,
          ...(description.remoteSafe && item.nativeApproval ? {
            argumentsDigest: argumentsDigest(item.nativeApproval),
          } : {}),
          ...(item.nativeApproval?.workspaceDeletion ? { deletionFingerprint: item.nativeApproval.workspaceDeletion.fingerprint } : {}),
        },
        createdAtMs: now, expiresAtMs: now + REMOTE_INTERACTION_TTL_MS,
      }, { deferProjection: syncOnly });
      if (!state) return false;
      if (syncOnly) console.debug('[DshRemoteInteractions] Registered approval with remote control off', {
        requestId: request.requestId, eligible: description.remoteSafe,
      });
      request.approval = state;
    } else {
      const raw = request.toolInput.questions;
      if (!Array.isArray(raw) || request.toolInput.secretStore !== undefined) return false;
      const normalized = normalizeDshQuestionItems(raw);
      if (!normalized) {
        console.warn('[DshRemoteInteractions] Keeping user-questions local-only; payload did not satisfy remote question contract', {
          count: raw.length,
        });
        return false;
      }
      const { items, rawIdByWireId } = normalized;
      wireIdByRawId = normalized.wireIdByRawId;
      // The deadline is part of the operation digest. Replay must preserve the
      // original deadline and still match the owner, turn, call and questions.
      const previous = this.questions.getState(request.requestId);
      const expiresAt = previous ? Date.parse(previous.expiresAt) : now + REMOTE_INTERACTION_TTL_MS;
      const state = this.questions.register({
        kind: 'native', operation, requestId: request.requestId, sessionId, createdAt: now, expiresAt, remoteOnlyExpiry: true, questions: items,
        resolve: async (response, submissionId) => {
          const answers = items.map(q => {
            const values = response.answers[q.questionId] ?? [];
            const selected = values.filter(v => q.options.some(o => o.label === v));
            const custom = values.find(v => !selected.includes(v));
            return { id: rawIdByWireId.get(q.questionId) ?? q.questionId, selected, ...(custom ? { custom } : {}) };
          });
          const cancel = response.action === 'cancel';
          const outcome: DshWaterfallOutcome = cancel
            ? { kind: 'rejected', error: { name: 'UserQuestionError', message: 'The question was cancelled.', code: 'ASK_ABORTED' } }
            : { kind: 'result', value: { answers } };
          const result = await this.deliver(request.requestId, submissionId, outcome);
          if (result === DshWaterfallReceipt.Applied) return { kind: 'confirmed', status: cancel ? 'cancelled' : 'answered', answers: response.answers };
          return { kind: result === DshWaterfallReceipt.Stale ? 'known_not_applied' : 'unknown' };
        },
      });
      if (!state || state.status !== RemoteQuestionStatus.Pending) return false;
      if (state.requiresLocalAction && !state.remoteAllowed && state.resolution.phase === 'idle' && expiresAt > now) return false;
    }
    this.live.set(request.requestId, {
      ...item,
      rootRequestId,
      runId: binding.remoteRunId,
      owner,
      question: kind === 'user-questions',
      ...(wireIdByRawId ? { wireIdByRawId } : {}),
    });
    return true;
  }

  private async deliver(id: string, submissionId: string | undefined, outcome: DshWaterfallOutcome): Promise<DshWaterfallReceipt> {
    const live = this.live.get(id);
    if (!submissionId || !live?.event.confirmDelivery || live.event.signal.aborted || !this.deps.isCurrentTurn(live.sessionId, live.rootRequestId)
      || this.deps.evidence.binding(live.sessionId, live.rootRequestId)?.remoteRunId !== live.runId
      || !sameOwner(live.owner, this.deps.currentOwner()) || !sameOwner(live.owner, this.deps.remote.owner(live.sessionId))) return DshWaterfallReceipt.Stale;
    const outcomeHash = createHash('sha256').update(JSON.stringify(outcome)).digest('hex');
    this.deps.remote.put(receiptKey(id), { owner: live.owner, submissionId, eventId: live.event.eventId, sessionId: live.event.agentId, outcomeHash } satisfies NativeReceipt);
    const receipt = live.event.confirmDelivery();
    this.live.delete(id);
    live.resolve(outcome);
    return receipt;
  }

  async reconcileReceipt(id: string, submissionId: string): Promise<boolean> {
    const receipt = this.deps.remote.get<NativeReceipt>(receiptKey(id));
    const client = this.deps.client();
    if (!receipt?.owner || !client || receipt.submissionId !== submissionId || !sameOwner(receipt.owner, this.deps.currentOwner())) return false;
    const result = await client.callOps<{ matched: boolean }>(DshOpsAction.InspectDecisionReceipt, { eventId: receipt.eventId, sessionId: receipt.sessionId, outcomeHash: receipt.outcomeHash }, AbortSignal.timeout(4_000));
    return result?.matched === true && sameOwner(receipt.owner, this.deps.currentOwner());
  }

  desktopQuestion(id: string, result: PermissionResult) {
    const wire = result.behavior === 'allow' ? result.updatedInput?.answers : undefined;
    if (Array.isArray(wire)) {
      const wireIdByRawId = this.live.get(id)?.wireIdByRawId;
      const answers: QuestionAnswers = {};
      for (const answer of wire) {
        if (!answer || typeof answer.id !== 'string' || !Array.isArray(answer.selected)) return result;
        const wireId = wireIdByRawId?.get(answer.id) ?? answer.id;
        const custom = typeof answer.custom === 'string' && answer.custom.trim() && !answer.selected.includes(answer.custom)
          ? [answer.custom]
          : [];
        answers[wireId] = [...answer.selected, ...custom];
      }
      return { behavior: 'allow' as const, updatedInput: { answers } };
    }
    return result;
  }

  submitQuestion(id: string, result: PermissionResult, options?: QuestionDecisionOptions) {
    if (options?.source !== 'mobile') return this.questions.submit(id, this.desktopQuestion(id, result), options);
    const guard = options.beforeDispatch;
    return this.questions.submit(id, result, !guard ? options : { ...options, beforeDispatch: async () => {
      await guard();
      if (!this.configuration.questionsEnabled || !this.deps.ready()) throw new Error('QUESTION_UNAVAILABLE');
    } });
  }
  submitApproval(id: string, result: PermissionResult, options?: ApprovalDecisionOptions) {
    return this.approvals.submit(id, result.behavior === 'allow' ? 'allow-once' : 'deny', options);
  }
  registerQuestion(input: QuestionRegistration) { return this.deps.ready() ? this.questions.register(input) : null; }
  settleQuestion(id: string, result: { status: Exclude<QuestionStatus, 'pending'>; answers?: QuestionAnswers }) { this.questions.settle(id, result); }
  reconcileApproval(id: string, options?: ApprovalReconcileOptions) { return this.approvals.reconcileSubmission(id, options); }
  expire(now?: number) { this.approvals.expire(now); this.questions.expirePending(now); }
  closeSession(id: string, runId: string | null, status?: 'cancelled' | 'expired' | 'superseded'): void {
    this.approvals.closeSession(id, runId, status);
    this.questions.closeSession(id, runId);
    // Keep the native waterfall in lockstep with closed durable decisions so a
    // dismissed prompt never leaves DSH blocked waiting for a decision.
    for (const [requestId, item] of [...this.live.entries()]) {
      if (item.sessionId !== id || (runId !== null && item.runId !== runId)) continue;
      const settled = item.question
        ? this.questions.getState(requestId)?.status !== 'pending'
        : this.approvals.getState(requestId)?.status !== 'pending';
      if (!settled) continue;
      this.live.delete(requestId);
      item.resolve(item.question
        ? { kind: 'rejected', error: { name: 'UserQuestionError', message: 'The question was cancelled.', code: 'ASK_ABORTED' } }
        : { kind: 'result', value: 'cancelled' });
    }
  }
  closeTurn(id: string, requestId: string | undefined): void {
    if (!requestId) return;
    try {
      const bound = this.deps.evidence.binding(id, requestId);
      if (!bound) return;
      this.closeSession(id, bound.remoteRunId);
    } catch {
      console.warn('[DshRemoteInteractions] Could not persist the original turn closure');
    }
  }

  cancel(id: string): void {
    const item = this.live.get(id);
    if (!item) return;
    this.live.delete(id);
    try {
      if (item.question && isDshTransportError(item.event.signal.reason)) this.questions.suspend(id);
      else if (item.question) this.questions.cancelRequest(id);
      else this.approvals.cancelRequest(id);
    } catch {
      // The original dispatcher has been detached even if its durable projection is unavailable.
      console.warn('[DshRemoteInteractions] Could not persist cancellation of a closed waterfall');
    }
  }
}
