/**
 * Utility functions and types for message display in conversation views.
 * Extracted from CoworkSessionDetail.tsx for reuse by ConversationTurnsView.
 */
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
  gatewayRetryLabel,
  isInternalCompactionSystemText,
  isModelStreamInterruptedError,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { type CoworkTurnUsage, type CoworkTurnUsageAnchor, CoworkTurnUsageStatus, TurnUsageModelType } from '../../../shared/cowork/llmTurnUsage';
import { getGatewayErrorCode, getGatewayHttpCode } from '../../../shared/cowork/modelGateway';
import { isDshSubagentSpawn, SubagentToolName } from '../../../shared/cowork/subagent';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import { MediaTaskStatus, TERMINAL_MEDIA_TASK_STATUSES } from '../../../shared/media/constants';
import { parseModelPresetId, parseModelPresetModelId } from '../../../shared/modelPresets/constants';
import { hasToolResultMediaAssets, normalizeFilePathForDedup } from '../../services/artifactParser';
import { i18nService } from '../../services/i18n';
import { modelPresetName } from '../../services/modelPresets';
import type { Artifact } from '../../types/artifact';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { formatModelDisplayName } from '../../utils/modelDisplayName';
import { ActivityStepKind } from './constants';
import type { MediaPollingGroup } from './MediaPollingIndicator';
import type { MediaTaskPresentations } from './mediaTaskPresentation';
import { activityToolOutcome } from './toolOutcome';

// ── Types ────────────────────────────────────────────────────────────────────

export type TodoStatus = 'completed' | 'in_progress' | 'pending' | 'unknown';

export type ParsedTodoItem = {
  primaryText: string;
  secondaryText: string | null;
  status: TodoStatus;
};

export type ToolGroupItem = {
  type: 'tool_group';
  toolUse: CoworkMessage;
  toolResult?: CoworkMessage | null;
  mediaPollOrdinal?: number;
};

export type DisplayItem =
  | { type: 'message'; message: CoworkMessage }
  | ToolGroupItem;

export type AssistantTurnItem =
  | { type: 'assistant'; message: CoworkMessage }
  | { type: 'system'; message: CoworkMessage }
  | { type: 'tool_group'; group: ToolGroupItem }
  | { type: 'tool_result'; message: CoworkMessage };

export type ConversationTurn = {
  id: string;
  /** Owner of the leading partial turn, used for its React key and measured height. */
  presentationId?: string;
  userMessage: CoworkMessage | null;
  assistantItems: AssistantTurnItem[];
  /** Usage for a turn whose user message is outside the loaded page. */
  inheritedTurnUsage?: CoworkTurnUsageAnchor;
  /**
   * Set on turns without their own user message: when the work they continue
   * started — the previous turn after a context compaction split, or a turn
   * that began before the loaded message window.
   */
  inheritedStartTimestamp?: number | null;
};

export type BuildConversationTurnsOptions = {
  /** For a partial message window: start of the turn its first message belongs to. */
  leadingTurnStartTimestamp?: number | null;
  leadingTurnUsage?: CoworkTurnUsageAnchor | null;
};

export const getTurnMessageIds = (turn: ConversationTurn): Set<string> => {
  const messageIds = new Set<string>();
  if (turn.userMessage) {
    messageIds.add(turn.userMessage.id);
  }
  for (const item of turn.assistantItems) {
    if (item.type === 'assistant' || item.type === 'system' || item.type === 'tool_result') {
      messageIds.add(item.message.id);
      continue;
    }
    if (item.type === 'tool_group') {
      messageIds.add(item.group.toolUse.id);
      if (item.group.toolResult) {
        messageIds.add(item.group.toolResult.id);
      }
    }
  }
  return messageIds;
};

/** The turn's assistant replies (text, not thinking), oldest first. */
export const getTurnReplyMessageIds = (turn: ConversationTurn): string[] => {
  const messageIds: string[] = [];
  for (const item of turn.assistantItems) {
    if (item.type === 'assistant' && !item.message.metadata?.isThinking) {
      messageIds.push(item.message.id);
    }
  }
  return messageIds;
};

/** Assistant replies at the end of a turn after the last tool step, oldest first. */
export const getTurnTrailingReplyMessageIds = (turn: ConversationTurn): string[] => {
  const messageIds: string[] = [];
  for (let index = turn.assistantItems.length - 1; index >= 0; index -= 1) {
    const item = turn.assistantItems[index];
    if (item.type === 'tool_group' || item.type === 'tool_result') break;
    if (item.type === 'assistant' && !item.message.metadata?.isThinking) {
      messageIds.push(item.message.id);
    }
  }
  return messageIds.reverse();
};

// ── Constants ────────────────────────────────────────────────────────────────

export const COWORK_DETAIL_CONTENT_CLASS = 'mx-auto w-full max-w-[760px]';
export const COWORK_DETAIL_GUTTER_CLASS = 'px-6 sm:px-8 lg:px-10';

const TOOL_USE_ERROR_TAG_PATTERN = /^<tool_use_error>([\s\S]*?)<\/tool_use_error>$/i;
const ANSI_ESCAPE_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;
export const MEDIA_TOKEN_DISPLAY_RE = /\n?MEDIA:\s*`?[^`\n]+?`?\s*$/gim;
const SILENT_TOKEN_RE = /^[`*_~"'""''()[\]{}<>.,!?;:，。！？；：\s-]{0,8}NO_REPLY[`*_~"'""''()[\]{}<>.,!?;:，。！？；：\s-]{0,8}$/i;
export const TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS = 16 * 1024;
export const TOOL_RESULT_COLLAPSED_PREVIEW_MAX_CHARS = 4 * 1024;
export const STRUCTURED_TEXT_FORMAT_MAX_CHARS = 128 * 1024;

export type ToolResultCollapsedDisplay = {
  hasText: boolean;
  text: string;
  lineCount: number;
  isLarge: boolean;
  sizeLabel: string | null;
};

// ── Pure utility functions ───────────────────────────────────────────────────

export const formatUnknown = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

export const getStringArray = (value: unknown): string | null => {
  if (!Array.isArray(value)) return null;
  const lines = value.filter((item) => typeof item === 'string') as string[];
  return lines.length > 0 ? lines.join('\n') : null;
};

export const normalizeToolName = (value: string): string => {
  let name = value.toLowerCase();
  if (isDshSubagentSpawn(name)) name = SubagentToolName.Spawn;
  if (name === SubagentToolName.DshWait) name = SubagentToolName.Yield;
  return name.replace(/[\s_]+/g, '');
};

const MCP_TOOL_NAME_SEPARATOR = '__';

/** MCP tools reach the agent as `<server>__<tool>`, e.g. `tavily__tavily_search`. */
export const isMcpToolName = (toolName: string | undefined): boolean => (
  Boolean(toolName?.includes(MCP_TOOL_NAME_SEPARATOR))
);

/** The action half of an MCP tool name, the part a reader cares about. */
const getMcpToolActionName = (toolName: string): string => (
  toolName.slice(toolName.lastIndexOf(MCP_TOOL_NAME_SEPARATOR) + MCP_TOOL_NAME_SEPARATOR.length)
);

const NormalizedShellToolName = {
  Bash: 'bash',
  Exec: 'exec',
  Shell: 'shell',
  Pwsh: 'pwsh',
} as const;

const NormalizedJobToolName = {
  Process: 'process',
  JobOutput: 'joboutput',
  JobList: 'joblist',
  JobKill: 'jobkill',
} as const;

export const getToolDisplayName = (toolName: string | undefined): string => {
  if (!toolName) return 'Tool';
  const normalized = normalizeToolName(toolName);
  switch (normalized) {
    case 'cron':
      return 'Cron';
    case NormalizedShellToolName.Exec:
    case NormalizedShellToolName.Bash:
    case NormalizedShellToolName.Shell:
      return 'Bash';
    case NormalizedShellToolName.Pwsh:
      return 'PowerShell';
    case 'read':
    case 'readfile':
      return 'Read';
    case 'write':
    case 'writefile':
      return 'Write';
    case 'edit':
    case 'editfile':
      return 'Edit';
    case 'multiedit':
      return 'MultiEdit';
    case NormalizedJobToolName.Process:
    case NormalizedJobToolName.JobOutput:
    case NormalizedJobToolName.JobList:
    case NormalizedJobToolName.JobKill:
      return 'Process';
    case 'sessionsspawn':
      return 'Subagent';
    case 'sessionsyield':
      return i18nService.t('coworkToolWaitingSubagents');
    default:
      if (isMcpToolName(toolName)) {
        return getMcpToolActionName(toolName).replace(/[_-]+/g, ' ').trim() || toolName;
      }
      return toolName;
  }
};

export const isBashLikeToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  const normalized = normalizeToolName(toolName);
  return normalized === NormalizedShellToolName.Bash
    || normalized === NormalizedShellToolName.Exec
    || normalized === NormalizedShellToolName.Shell
    || normalized === NormalizedShellToolName.Pwsh;
};

export const getToolInputString = (
  input: Record<string, unknown>,
  keys: string[],
): string | null => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
  }
  return null;
};

export const truncatePreview = (value: string, maxLength = 120): string =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;

export const normalizeToolResultText = (value: string): string => {
  const withoutAnsi = value.replace(ANSI_ESCAPE_PATTERN, '');
  const errorTagMatch = withoutAnsi.trim().match(TOOL_USE_ERROR_TAG_PATTERN);
  const cleaned = errorTagMatch ? errorTagMatch[1].trim() : withoutAnsi;
  return cleaned.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
};

export const isTodoWriteToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  return normalizeToolName(toolName) === 'todowrite';
};

export const isCronToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  return normalizeToolName(toolName) === 'cron';
};

/**
 * Tools that publish the agent's plan or progress note instead of doing
 * work: OpenClaw's progress_card (which replaced update_plan) and TodoWrite.
 */
const PLAN_TOOL_NAMES = new Set(['progresscard', 'updateplan', 'todowrite']);

export const isPlanToolName = (toolName: string | undefined): boolean => (
  toolName !== undefined && PLAN_TOOL_NAMES.has(normalizeToolName(toolName))
);

const PROCESS_OUTPUT_ACTIONS = new Set(['poll', 'log', 'list']);
const DSH_JOB_OUTPUT_TOOL_NAMES: ReadonlySet<string> = new Set([
  NormalizedJobToolName.JobOutput,
  NormalizedJobToolName.JobList,
]);
const PROCESS_TOOL_NAMES: ReadonlySet<string> = new Set([
  NormalizedJobToolName.Process,
  NormalizedJobToolName.JobOutput,
  NormalizedJobToolName.JobList,
  NormalizedJobToolName.JobKill,
]);

/**
 * A `process` call (OpenClaw) or `job_output`/`job_list` call (DSH) that only
 * reads what a background command printed: waiting on a command already on
 * screen, not a new step.
 */
export const isProcessOutputCheck = (group: ToolGroupItem): boolean => {
  const rawName = group.toolUse.metadata?.toolName;
  if (typeof rawName !== 'string') return false;
  const normalized = normalizeToolName(rawName);
  if (DSH_JOB_OUTPUT_TOOL_NAMES.has(normalized)) return true;
  if (normalized !== NormalizedJobToolName.Process) return false;
  const action = getToolInputString(group.toolUse.metadata?.toolInput ?? {}, ['action']);
  return action !== null && PROCESS_OUTPUT_ACTIONS.has(action.trim().toLowerCase());
};

export const getCronToolSummary = (input: Record<string, unknown>): string | null => {
  const action = getToolInputString(input, ['action']);
  if (!action) return null;

  const job = input.job && typeof input.job === 'object'
    ? input.job as Record<string, unknown>
    : null;
  const jobName = job
    ? getToolInputString(job, ['name', 'id'])
    : null;
  const jobId = getToolInputString(input, ['jobId', 'id'])
    ?? (job ? getToolInputString(job, ['id']) : null);
  const wakeText = getToolInputString(input, ['text']);

  switch (action) {
    case 'add':
      return [action, jobName ?? jobId].filter(Boolean).join(' · ');
    case 'update':
    case 'remove':
    case 'run':
    case 'runs':
      return [action, jobId ?? jobName].filter(Boolean).join(' · ');
    case 'wake':
      return [action, wakeText].filter(Boolean).join(' · ');
    default:
      return action;
  }
};

export const formatStructuredText = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return value;
  }
  if (trimmed.length > STRUCTURED_TEXT_FORMAT_MAX_CHARS) {
    return value;
  }

  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return value;
  }
};

export const toTrimmedString = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() ? value.trim() : null
);

export const normalizeTodoStatus = (value: unknown): TodoStatus => {
  const normalized = typeof value === 'string'
    ? value.trim().toLowerCase().replace(/-/g, '_')
    : '';

  if (normalized === 'completed') return 'completed';
  if (normalized === 'in_progress' || normalized === 'running') return 'in_progress';
  if (normalized === 'pending' || normalized === 'todo') return 'pending';
  return 'unknown';
};

export const parseTodoWriteItems = (input: unknown): ParsedTodoItem[] | null => {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  if (!Array.isArray(record.todos)) return null;

  const parsedItems = record.todos
    .map((rawTodo) => {
      if (!rawTodo || typeof rawTodo !== 'object') {
        return null;
      }

      const todo = rawTodo as Record<string, unknown>;
      const activeForm = toTrimmedString(todo.activeForm);
      const content = toTrimmedString(todo.content);
      const primaryText = activeForm ?? content ?? i18nService.t('coworkTodoUntitled');
      const secondaryText = content && content !== primaryText ? content : null;

      return {
        primaryText,
        secondaryText,
        status: normalizeTodoStatus(todo.status),
      } satisfies ParsedTodoItem;
    })
    .filter((item): item is ParsedTodoItem => item !== null);

  return parsedItems.length > 0 ? parsedItems : null;
};

export const getTodoWriteSummary = (items: ParsedTodoItem[]): string => {
  const completedCount = items.filter((item) => item.status === 'completed').length;
  const inProgressCount = items.filter((item) => item.status === 'in_progress').length;
  const pendingCount = items.length - completedCount - inProgressCount;

  const summary = [
    `${items.length} ${i18nService.t('coworkTodoItems')}`,
    `${completedCount} ${i18nService.t('coworkTodoCompleted')}`,
    `${inProgressCount} ${i18nService.t('coworkTodoInProgress')}`,
    `${pendingCount} ${i18nService.t('coworkTodoPending')}`,
  ];

  const activeItem = items.find((item) => item.status === 'in_progress');
  if (activeItem) {
    summary.push(activeItem.primaryText);
  }

  return summary.join(' · ');
};

/** A plan or progress note the agent published: an ordered checklist, a markdown note, or both. */
export type ActivityPlan = {
  steps: ParsedTodoItem[];
  markdown: string | null;
};

const parsePlanSteps = (value: unknown): ParsedTodoItem[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((rawStep): ParsedTodoItem[] => {
    if (!rawStep || typeof rawStep !== 'object') return [];
    const step = rawStep as Record<string, unknown>;
    const text = toTrimmedString(step.step) ?? toTrimmedString(step.content) ?? toTrimmedString(step.title);
    return text ? [{ primaryText: text, secondaryText: null, status: normalizeTodoStatus(step.status) }] : [];
  });
};

/**
 * The plan a plan tool call publishes, or null when it publishes nothing
 * (progress_card called with both parts empty clears the card).
 */
export const parseActivityPlan = (
  toolName: string | undefined,
  toolInput: unknown,
): ActivityPlan | null => {
  if (!isPlanToolName(toolName) || !toolInput || typeof toolInput !== 'object') return null;
  if (isTodoWriteToolName(toolName)) {
    const steps = parseTodoWriteItems(toolInput);
    return steps ? { steps, markdown: null } : null;
  }
  const input = toolInput as Record<string, unknown>;
  const steps = parsePlanSteps(input.plan);
  // update_plan (older runtimes) calls its note `explanation`.
  const markdown = toTrimmedString(input.markdown) ?? toTrimmedString(input.explanation);
  return steps.length > 0 || markdown ? { steps, markdown } : null;
};

export const getToolInputSummary = (
  toolName: string | undefined,
  toolInput?: Record<string, unknown>
): string | null => {
  if (!toolName || !toolInput) return null;
  const input = toolInput as Record<string, unknown>;
  if (isTodoWriteToolName(toolName)) {
    const items = parseTodoWriteItems(input);
    return items ? getTodoWriteSummary(items) : null;
  }

  const normalizedToolName = normalizeToolName(toolName);

  switch (normalizedToolName) {
    case 'cron':
      return getCronToolSummary(input);
    case NormalizedShellToolName.Bash:
    case NormalizedShellToolName.Exec:
    case NormalizedShellToolName.Shell:
    case NormalizedShellToolName.Pwsh:
      return getToolInputString(input, ['command', 'cmd', 'script'])
        ?? getStringArray(input.commands);
    case 'read':
    case 'readfile':
    case 'write':
    case 'writefile':
    case 'edit':
    case 'editfile':
    case 'multiedit':
      return getToolInputString(input, ['file_path', 'path', 'filePath', 'target_file', 'targetFile'])
        ?? (
          typeof input.content === 'string' && input.content.trim()
            ? truncatePreview(input.content.split('\n')[0].trim())
            : null
        );
    case 'glob':
    case 'grep':
      return getToolInputString(input, ['pattern', 'query']);
    case 'task':
      return getToolInputString(input, ['description', 'task']);
    case 'webfetch':
      return getToolInputString(input, ['url']);
    case 'image':
      return getToolInputString(input, ['path', 'file_path', 'filePath', 'url']);
    case 'browser': {
      const action = getToolInputString(input, ['action']);
      const target = getToolInputString(input, ['url', 'name', 'selector', 'text']);
      return [action, target ? truncatePreview(target, 60) : null].filter(Boolean).join(' · ') || null;
    }
    case NormalizedJobToolName.Process: {
      const action = getToolInputString(input, ['action']);
      const sessionId = getToolInputString(input, ['sessionId', 'session_id']);
      if (action && sessionId) return `${action} · ${sessionId}`;
      return action ?? sessionId;
    }
    case NormalizedJobToolName.JobOutput: {
      const jobId = getToolInputString(input, ['job_id', 'jobId']);
      return jobId ? `output · ${jobId}` : 'output';
    }
    case NormalizedJobToolName.JobList:
      return 'list';
    case NormalizedJobToolName.JobKill: {
      const jobId = getToolInputString(input, ['job_id', 'jobId']);
      return jobId ? `kill · ${jobId}` : 'kill';
    }
    case 'sessionsspawn': {
      const spawnAgent = getToolInputString(input, ['agentId', 'agent_id', 'name']);
      const spawnTask = getToolInputString(input, ['task', 'description', 'prompt']);
      return [spawnAgent, spawnTask ? truncatePreview(spawnTask) : null].filter(Boolean).join(' · ');
    }
    default:
      return null;
  }
};

export const formatToolInput = (
  toolName: string | undefined,
  toolInput?: Record<string, unknown>
): string | null => {
  if (!toolInput) return null;
  const summary = getToolInputSummary(toolName, toolInput);
  if (summary && summary.trim()) {
    return summary;
  }
  return formatUnknown(toolInput);
};

export const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const getToolResultRawText = (message: CoworkMessage): string => {
  if (hasText(message.content)) {
    return message.content;
  }
  if (hasText(message.metadata?.toolResult)) {
    return message.metadata?.toolResult ?? '';
  }
  if (hasText(message.metadata?.error)) {
    return message.metadata?.error ?? '';
  }
  return '';
};

export const getToolResultDisplay = (message: CoworkMessage): string => {
  const rawText = getToolResultRawText(message);
  return hasText(rawText)
    ? formatStructuredText(normalizeToolResultText(rawText))
    : '';
};

export const getToolResultLineCount = (result: string): number => {
  if (!result) return 0;
  let lineCount = 1;
  for (let index = 0; index < result.length; index += 1) {
    if (result.charCodeAt(index) === 10) {
      lineCount += 1;
    }
  }
  return lineCount;
};

const formatToolResultSize = (charCount: number): string => {
  if (charCount < 1024) {
    return `${charCount} B`;
  }
  if (charCount < 1024 * 1024) {
    return `${Math.ceil(charCount / 1024)} KB`;
  }
  return `${(charCount / (1024 * 1024)).toFixed(1)} MB`;
};

export const getToolResultLineCountSummary = (lineCount: number): string => {
  const unit = i18nService.t(lineCount === 1 ? 'coworkToolOutputLine' : 'coworkToolOutputLines');
  return i18nService.t('coworkToolOutputLineCount')
    .replace('{count}', String(lineCount))
    .replace('{unit}', unit);
};

export const getLargeToolResultSummary = (sizeLabel: string): string =>
  i18nService.t('coworkToolLargeOutput').replace('{size}', sizeLabel);

export const getActivityIndicatorStatusText = (
  isContextMaintenance = false,
  isLongWaiting = false,
  hasContent = false,
): string => {
  if (isContextMaintenance) {
    return i18nService.t('coworkContextMaintenanceRunning');
  }
  if (isLongWaiting) {
    return i18nService.t('coworkModelResponseWaitingLong');
  }
  return i18nService.t(hasContent ? 'coworkProcessing' : 'coworkThinking');
};

/**
 * Phase words shown while the model is silent, rotated by the activity indicator so the
 * status keeps moving instead of sitting on "Thinking" for a minute. The first entry is
 * always the plain thinking label, so the initial render matches getActivityIndicatorStatusText.
 */
export const getThinkingPhaseLabels = (): string[] => {
  const phases = i18nService.t('coworkThinkingPhases')
    .split('|')
    .map(phase => phase.trim())
    .filter(Boolean);
  return phases.length > 0 ? phases : [i18nService.t('coworkThinking')];
};

export const isToolGroupSettled = (group: ToolGroupItem): boolean => {
  const meta = group.toolResult?.metadata;
  if (!group.toolResult) return false;
  return !(meta?.isStreaming && !meta?.isFinal);
};

/** Tool steps of this turn that already have a final result; shown next to the live timer. */
export const countTurnCompletedSteps = (turn: ConversationTurn): number => {
  let count = 0;
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group' && isToolGroupSettled(item.group)) count += 1;
  }
  return count;
};

export const formatElapsedDuration = (elapsedMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${totalSeconds % 60}s`;
  }
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
};

export const getToolResultCollapsedDisplay = (message: CoworkMessage): ToolResultCollapsedDisplay => {
  const rawText = getToolResultRawText(message);
  if (!hasText(rawText)) {
    return {
      hasText: false,
      text: '',
      lineCount: 0,
      isLarge: false,
      sizeLabel: null,
    };
  }

  if (rawText.length > TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS) {
    const previewText = normalizeToolResultText(rawText.slice(0, TOOL_RESULT_COLLAPSED_PREVIEW_MAX_CHARS));
    return {
      hasText: hasText(previewText) || hasText(rawText),
      text: previewText,
      lineCount: 0,
      isLarge: true,
      sizeLabel: formatToolResultSize(rawText.length),
    };
  }

  const displayText = getToolResultDisplay(message);
  return {
    hasText: hasText(displayText),
    text: displayText,
    lineCount: hasText(displayText) ? getToolResultLineCount(displayText) : 0,
    isLarge: false,
    sizeLabel: null,
  };
};

// ── Message classification ───────────────────────────────────────────────────

export const isSilentAssistantMessage = (message: CoworkMessage): boolean => (
  message.type === 'assistant' && SILENT_TOKEN_RE.test(message.content.trim())
);

export const isModelReconnectMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ModelReconnect
);

/** Only a notice at the end of this session can resume generation. */
export const getTurnContinuationMessageId = (session: {
  messages: readonly CoworkMessage[];
  messagesOffset?: number;
  totalMessages?: number;
}): string | null => {
  const end = (session.messagesOffset ?? 0) + session.messages.length;
  if (end < (session.totalMessages ?? end)) return null;
  let index = session.messages.length - 1;
  // Switching models appends a divider, but does not resume the failed turn.
  while (index >= 0 && isModelChangeMessage(session.messages[index])) index--;
  const last = session.messages[index];
  if (last?.type !== 'system') return null;
  if (getGatewayErrorCode(last.metadata)) return last.id;
  if (index !== session.messages.length - 1) return null;
  return isModelStreamInterruptedError(last.metadata) || last.metadata?.kind === CoworkSystemMessageKind.OutputLimit
    ? last.id : null;
};

export const isContextCompactionMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ContextCompaction
);

export const isAutoContextCompactionMessage = (message: CoworkMessage): boolean => (
  isContextCompactionMessage(message) && message.metadata?.mode === ContextCompactionMode.Auto
);

export const isModelChangeMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ModelChanged
  && !!message.metadata.modelChange
);

export const isSessionResetMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.SessionReset
);

export const isForkCompactionSummaryMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
);

export const isLegacyInternalCompactionSystemMessage = (message: CoworkMessage): boolean => (
  message.type === 'system'
  && !message.metadata?.kind
  && isInternalCompactionSystemText(message.content)
);

const isRenderableAssistantOrSystemMessage = (message: CoworkMessage): boolean => {
  if (isSilentAssistantMessage(message)) {
    return false;
  }
  if (isLegacyInternalCompactionSystemMessage(message)) {
    return false;
  }
  if (isForkCompactionSummaryMessage(message)) {
    return false;
  }
  if (isModelChangeMessage(message)) return true;
  if (isSessionResetMessage(message)) return true;
  if (isContextCompactionMessage(message)) return true;
  if (hasText(message.content) || hasText(message.metadata?.error)) {
    return true;
  }
  if (message.metadata?.isThinking) {
    return true;
  }
  return false;
};

const isVisibleAssistantTurnItem = (item: AssistantTurnItem): boolean => {
  if (item.type === 'assistant' || item.type === 'system') {
    return isRenderableAssistantOrSystemMessage(item.message);
  }
  if (item.type === 'tool_result') {
    return getToolResultCollapsedDisplay(item.message).hasText;
  }
  return true;
};

export const getVisibleAssistantItems = (assistantItems: AssistantTurnItem[]): AssistantTurnItem[] =>
  assistantItems.filter(isVisibleAssistantTurnItem);

export const hasRenderableAssistantContent = (turn: ConversationTurn): boolean => (
  getVisibleAssistantItems(turn.assistantItems).length > 0
);

// True when the turn contains an element that carries its own running
// state (pending or still-streaming tool step, media generation, streaming
// thinking block). Kept in step with ActivityGroupBlock's live-item check.
export const turnHasSelfIndicatingActivity = (turn: ConversationTurn): boolean =>
  turn.assistantItems.some(item => {
    if (item.type === 'tool_group') {
      return !isToolGroupSettled(item.group)
        || isMediaGenerateRunning(item.group)
        || isMediaStatusPollRunning(item.group);
    }
    return item.type === 'assistant'
      && Boolean(item.message.metadata?.isThinking)
      && Boolean(item.message.metadata?.isStreaming);
  });

// Earliest timestamp of the turn — the stable start time for the activity
// indicator's elapsed counter and the duration line. Orphan turns (after a
// context compaction split, or at the start of a partial message window)
// inherit the start of the work they continue, so the counter neither resets
// nor depends on how much history is loaded; null without any timestamps.
export const getTurnStartTimestamp = (turn: ConversationTurn): number | null => {
  let earliest: number | null = null;
  const consider = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      earliest = earliest == null ? value : Math.min(earliest, value);
    }
  };
  consider(turn.inheritedStartTimestamp);
  consider(turn.userMessage?.timestamp);
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      consider(item.group.toolResult?.timestamp);
      continue;
    }
    consider(item.message.timestamp);
  }
  return earliest;
};

// Latest message timestamp in the turn — the end anchor for the completed
// turn's total duration line.
export const getTurnEndTimestamp = (turn: ConversationTurn): number | null => {
  let latest: number | null = null;
  const consider = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      latest = latest == null ? value : Math.max(latest, value);
    }
  };
  consider(turn.userMessage?.timestamp);
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      consider(item.group.toolResult?.timestamp);
      continue;
    }
    consider(item.message.timestamp);
  }
  return latest;
};

// Failed tool steps in a turn. Reported to analytics only: the folded
// duration line stays neutral, and the expanded rows mark each failure.
export const countTurnFailedSteps = (turn: ConversationTurn): number => {
  let failed = 0;
  for (const item of turn.assistantItems) {
    if (item.type !== 'tool_group') continue;
    const metadata = item.group.toolResult?.metadata;
    if (metadata?.isError || metadata?.error) failed += 1;
  }
  return failed;
};

/** Localized duration for the collapsed-process line, e.g. "21分钟 45秒" / "21m 45s". */
export const formatTurnDuration = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return i18nService.t('coworkDurationHours')
      .replace('{hours}', String(hours))
      .replace('{minutes}', String(minutes));
  }
  if (minutes > 0) {
    return i18nService.t('coworkDurationMinutes')
      .replace('{minutes}', String(minutes))
      .replace('{seconds}', String(seconds));
  }
  return i18nService.t('coworkDurationSecondsOnly').replace('{seconds}', String(seconds));
};

// Changes whenever streamed content for the turn grows. The activity
// indicator uses this to tell "output is flowing" (stay hidden) from a quiet
// gap with nothing on screen animating (fade in).
export const getTurnActivityFingerprint = (turn: ConversationTurn): string => {
  let contentLength = 0;
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      contentLength += item.group.toolUse.content.length;
      contentLength += item.group.toolResult?.content.length ?? 0;
    } else {
      contentLength += item.message.content.length;
    }
  }
  return `${turn.id}:${turn.assistantItems.length}:${contentLength}`;
};

// ── Build pipeline ───────────────────────────────────────────────────────────

// Older desktop builds saved DSH's model-only replacements without surfaceOp.
// Match the historical pruner's exact Unicode head/marker/tail even when the
// original call is on an unloaded page. A pending call can still finish late.
const legacyPruneMarker = '\n\n[... tool result middle pruned ...]\n\n';
const legacyHeadChars = 4096;
const legacyTailChars = 1024;

function hasPrunedLength(text: string, chars: number): boolean {
  // Only count code points when UTF-16 surrogate pairs can affect the length.
  if (text.length === chars) return !/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text);
  if (text.length < chars || text.length > 2 * chars) return false;
  let count = 0;
  for (let i = 0; i < text.length; count++) {
    i += text.codePointAt(i)! > 0xffff ? 2 : 1;
  }
  return count === chars;
}

function isLegacyPrunedCopy(message: CoworkMessage, group: ToolGroupItem | undefined): boolean {
  const meta = message.metadata;
  if (!meta?.toolUseId || !Number.isSafeInteger(meta.seq)) return false;
  if (meta.isFinal !== true && meta.externalSource !== CoworkSessionSource.DshExternal) return false;
  if (group && !isToolGroupSettled(group)) return false;

  const text = message.content;
  if (text.length > 2 * (legacyHeadChars + legacyTailChars) + legacyPruneMarker.length) return false;
  const marker = text.indexOf(legacyPruneMarker, legacyHeadChars);
  if (marker < 0) return false;
  const head = text.slice(0, marker);
  const tail = text.slice(marker + legacyPruneMarker.length);
  if (!hasPrunedLength(head, legacyHeadChars) || !hasPrunedLength(tail, legacyTailChars)) return false;
  const original = group?.toolResult?.content;
  return original === undefined || (original.startsWith(head) && original.endsWith(tail));
}

export const buildDisplayItems = (messages: CoworkMessage[]): DisplayItem[] => {
  const items: DisplayItem[] = [];
  const groupsByToolUseId = new Map<string, ToolGroupItem>();
  let pendingAdjacentGroup: ToolGroupItem | null = null;
  let beforeFirstCall = false;

  for (const message of messages) {
    if (isSilentAssistantMessage(message)) {
      continue;
    }
    if (isLegacyInternalCompactionSystemMessage(message)) {
      continue;
    }

    if (message.type === 'user') beforeFirstCall = true;
    if (message.type === 'tool_use') {
      beforeFirstCall = false;
      const group: ToolGroupItem = { type: 'tool_group', toolUse: message };
      items.push(group);

      const toolUseId = message.metadata?.toolUseId;
      if (typeof toolUseId === 'string' && toolUseId.trim()) {
        groupsByToolUseId.set(toolUseId, group);
      }
      pendingAdjacentGroup = group;
      continue;
    }

    if (message.type === 'tool_result') {
      let matched = false;
      const toolUseId = message.metadata?.toolUseId;
      const group = typeof toolUseId === 'string' ? groupsByToolUseId.get(toolUseId) : undefined;
      if (beforeFirstCall && isLegacyPrunedCopy(message, group)) continue;
      if (group) {
        group.toolResult = message;
        matched = true;
      } else if (pendingAdjacentGroup && !pendingAdjacentGroup.toolResult) {
        pendingAdjacentGroup.toolResult = message;
        matched = true;
      }

      pendingAdjacentGroup = null;
      if (!matched) {
        items.push({ type: 'message', message });
      }
      continue;
    }

    pendingAdjacentGroup = null;
    items.push({ type: 'message', message });
  }

  return items;
};

export const buildConversationTurns = (
  items: DisplayItem[],
  options: BuildConversationTurnsOptions = {},
): ConversationTurn[] => {
  const turns: ConversationTurn[] = [];
  let currentTurn: ConversationTurn | null = null;
  let orphanIndex = 0;

  const ensureTurn = (anchorMessageId?: string): ConversationTurn => {
    if (currentTurn) return currentTurn;
    const previousTurn = turns[turns.length - 1];
    const orphanTurn: ConversationTurn = {
      id: anchorMessageId ? `orphan-${anchorMessageId}` : `orphan-${orphanIndex++}`,
      userMessage: null,
      assistantItems: [],
      inheritedStartTimestamp: previousTurn
        ? getTurnStartTimestamp(previousTurn)
        : options.leadingTurnStartTimestamp ?? null,
    };
    turns.push(orphanTurn);
    currentTurn = orphanTurn;
    return orphanTurn;
  };

  for (const item of items) {
    if (item.type === 'message' && item.message.type === 'user') {
      currentTurn = {
        id: item.message.id,
        userMessage: item.message,
        assistantItems: [],
      };
      turns.push(currentTurn);
      continue;
    }

    if (item.type === 'tool_group') {
      const turn = ensureTurn(item.toolUse.id);
      turn.assistantItems.push({ type: 'tool_group', group: item });
      continue;
    }

    const message = item.message;
    if (isModelChangeMessage(message) || isSessionResetMessage(message)) {
      currentTurn = null;
      ensureTurn(message.id).assistantItems.push({ type: 'system', message });
      currentTurn = null;
      continue;
    }
    if (
      isContextCompactionMessage(message)
      && !isAutoContextCompactionMessage(message)
      && currentTurn?.assistantItems.length
    ) {
      currentTurn = null;
    }
    const turn = ensureTurn(message.id);

    if (message.type === 'assistant') {
      turn.assistantItems.push({ type: 'assistant', message });
      continue;
    }

    if (message.type === 'system') {
      turn.assistantItems.push({ type: 'system', message });
      continue;
    }

    if (message.type === 'tool_result') {
      turn.assistantItems.push({ type: 'tool_result', message });
      continue;
    }

    if (message.type === 'tool_use') {
      turn.assistantItems.push({
        type: 'tool_group',
        group: {
          type: 'tool_group',
          toolUse: message,
        },
      });
    }
  }

  if (options.leadingTurnUsage) {
    const leading = turns[0];
    const head = leading?.assistantItems[0];
    const startsAtNotice = head?.type === 'system' && (
      isModelChangeMessage(head.message) || isSessionResetMessage(head.message)
      || (isContextCompactionMessage(head.message) && !isAutoContextCompactionMessage(head.message))
    );
    if (leading && !leading.userMessage && !startsAtNotice) {
      leading.presentationId = options.leadingTurnUsage.userMessageId;
    }
    let finalLeadingTurn: ConversationTurn | null = null;
    for (const turn of turns) {
      if (turn.userMessage) break;
      if (turn.assistantItems.some(item => item.type === 'assistant')) {
        finalLeadingTurn = turn;
      }
    }
    if (finalLeadingTurn) finalLeadingTurn.inheritedTurnUsage = options.leadingTurnUsage;
  }

  return turns;
};

// ── Metadata helpers ─────────────────────────────────────────────────────────

export interface MessageModelLabelParts {
  /** Preset name when the turn ran on a preset, otherwise the model name. */
  name: string;
  /** The model a preset resolved to. */
  detail: string | null;
}

const concreteModelId = (value: unknown): string | undefined => {
  const id = typeof value === 'string' ? value.trim() : '';
  return id && !parseModelPresetModelId(id) ? id : undefined;
};

const readMessageModel = (metadata?: CoworkMessageMetadata | null) => {
  const presetId = parseModelPresetId(metadata?.modelPresetId)
    ?? parseModelPresetModelId(metadata?.model)
    ?? parseModelPresetModelId(metadata?.resolvedModelId);
  const resolved = concreteModelId(metadata?.resolvedModelId);
  const modelId = (presetId ? resolved : undefined) ?? concreteModelId(metadata?.model) ?? resolved;
  return { presetId, modelId };
};

export const getMessageModelLabelParts = (metadata?: CoworkMessageMetadata | null): MessageModelLabelParts | null => {
  const { presetId, modelId } = readMessageModel(metadata);
  const label = modelId ? formatModelDisplayName(modelId.split('/').pop() || modelId) : null;
  if (presetId) return { name: modelPresetName(presetId), detail: label };
  return label ? { name: label, detail: null } : null;
};

export const getMessageModelLabel = (metadata?: CoworkMessageMetadata | null): string | null => {
  const parts = getMessageModelLabelParts(metadata);
  if (!parts) return null;
  return parts.detail ? `${parts.name}（${parts.detail}）` : parts.name;
};

type TurnModelUsage = Pick<CoworkTurnUsage, 'status' | 'models' | 'modelUsage'>;

const readSettledTextModel = (usage?: TurnModelUsage | null): string | undefined => {
  if (usage?.status !== CoworkTurnUsageStatus.Settled) return undefined;
  const models = usage.modelUsage?.length
    ? usage.modelUsage.filter(row => row.type === TurnUsageModelType.Text).map(row => row.model)
    : usage.models;
  const concrete = [...new Set(models.map(concreteModelId).filter(id => id !== undefined))];
  return concrete.length === 1 ? concrete[0] : undefined;
};

/** Uses the turn's recorded selection for replies that carry no model metadata. */
export const resolveTurnModelMetadata = (
  assistant: CoworkMessageMetadata | undefined,
  user: CoworkMessageMetadata | null | undefined,
  usage?: TurnModelUsage | null,
): CoworkMessageMetadata | undefined => {
  const reply = readMessageModel(assistant);
  const turn = readMessageModel(user);
  const modelPresetId = reply.presetId ?? turn.presetId ?? undefined;
  const resolvedModelId = reply.modelId ?? turn.modelId ?? readSettledTextModel(usage);
  return modelPresetId || resolvedModelId ? { modelPresetId, resolvedModelId } : undefined;
};

export const messageMetaClassName = (visible: boolean, align: 'left' | 'right' = 'left'): string => [
  'flex items-center gap-2 mt-1 text-[11px] text-zinc-400 dark:text-zinc-500 select-none transition-opacity duration-200',
  align === 'right' ? 'justify-end' : '',
  visible ? 'opacity-100' : 'opacity-0 pointer-events-none',
].filter(Boolean).join(' ');

// ── Context compaction helpers ───────────────────────────────────────────────

export const getContextCompactionMessageLabel = (message: CoworkMessage, fallbackContent: string): string => {
  if (message.metadata?.mode === ContextCompactionMode.Manual && fallbackContent.trim()) {
    return fallbackContent;
  }

  switch (message.metadata?.status) {
    case ContextCompactionStatus.Running:
      return i18nService.t('coworkContextCompactionRunning');
    case ContextCompactionStatus.Retrying:
      return i18nService.t('coworkContextCompactionRetrying');
    case ContextCompactionStatus.Failed:
      return i18nService.t('coworkContextCompactionFailed');
    case ContextCompactionStatus.Completed:
      return i18nService.t('coworkContextCompactionCompleted');
    default:
      return fallbackContent.trim()
        ? fallbackContent
        : i18nService.t('coworkContextCompactionCompleted');
  }
};

// ── Model reconnect helpers ──────────────────────────────────────────────────

const readReconnectCount = (value: unknown): string => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? String(Math.floor(value)) : '?'
);

export const getModelReconnectMessageLabel = (message: CoworkMessage): string => {
  const attempt = readReconnectCount(message.metadata?.attempt);
  const max = readReconnectCount(message.metadata?.maxAttempts);
  if (message.metadata?.retryId) {
    const { status, retryStarted, maxAttempts } = message.metadata;
    const key = status === ModelReconnectStatus.Retrying ? 'coworkDshRetrying'
      : status === ModelReconnectStatus.Stopped && !retryStarted ? 'coworkDshRetryCancelled' : 'coworkDshRetried';
    return i18nService.t(key).replace('{attempt}', attempt).replace('{max}', maxAttempts === 0 ? '∞' : max);
  }
  const code = getGatewayHttpCode(message.metadata?.errorCode, message.metadata?.httpCode);
  if (code) return gatewayRetryLabel(message.metadata?.status, code, attempt, max, key => i18nService.t(key));
  switch (message.metadata?.status) {
    case ModelReconnectStatus.Recovered:
      return i18nService.t('coworkModelReconnectRecovered');
    case ModelReconnectStatus.Failed:
      return i18nService.t('coworkModelReconnectFailed').replace('{attempt}', attempt);
    case ModelReconnectStatus.Stopped:
      return i18nService.t('coworkModelReconnectStopped');
    case ModelReconnectStatus.Retrying:
    default:
      return i18nService.t('coworkModelReconnectRetrying')
        .replace('{attempt}', attempt)
        .replace('{max}', max);
  }
};

// ── Media generation utilities ──────────────────────────────────────────────

const MEDIA_TOKEN_MARKER_RE = /(^|\n)\s*MEDIA(?::\s*`?[^`\n]+?`?)?\s*$/im;
const PARTIAL_MEDIA_TOKEN_MARKER_RE = /(^|\n)\s*(?:M|ME|MED|MEDI|MEDIA)(?::\s*`?[^`\n]+?`?)?\s*$/im;
const MEDIA_FILE_LINK_DISPLAY_RE = /\[([^\]]+)\]\((file:\/\/[^)]*\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov)(?:\?[^)]*)?)\)/gi;
const LOCAL_VIDEO_PATH_DISPLAY_RE = /(?:^|[\s"'`(：:])((?:\/|[A-Za-z]:\/)[^\n"'`()\[\]]+\.(?:mp4|webm|mov))(?:[\s"'`)]|$)/gi;
const SAVED_GENERATED_MEDIA_RE = /^Saved generated (?:video|image)s?:/i;
const GENERATED_MEDIA_SUCCEEDED_RE = /^(?:Video|Image) generation succeeded\./i;
const GENERATED_VIDEO_TEXT_RE = /(?:视频(?:已生成|生成完成)|video\s+(?:generated|generation\s+succeeded|generation\s+complete))/i;
const TERMINAL_MEDIA_STATUSES = TERMINAL_MEDIA_TASK_STATUSES;

export type MediaStreamingInfo = {
  taskId?: string;
  upstreamTaskId?: string;
  pollCount?: number;
};

export type ConsolidatedItem = AssistantTurnItem | { type: 'media_polling_group'; group: MediaPollingGroup };

const stripMediaDisplayTokens = (value: string): string =>
  value.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();

const getDisplayPathFromFileUrl = (url: string): string => {
  let filePath = url.trim();
  if (filePath.startsWith('file:///')) {
    filePath = filePath.slice(7);
  } else if (filePath.startsWith('file://')) {
    filePath = filePath.slice(7);
  } else if (filePath.startsWith('file:/')) {
    filePath = filePath.slice(5);
  }
  const queryIndex = filePath.search(/[?#]/);
  if (queryIndex >= 0) {
    filePath = filePath.slice(0, queryIndex);
  }
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    // keep original
  }
  if (/^\/[A-Za-z]:/.test(filePath)) {
    filePath = filePath.slice(1);
  }
  return filePath.replace(/\\/g, '/');
};

const stripMediaFileLinksForDisplay = (value: string): string =>
  value
    .replace(MEDIA_FILE_LINK_DISPLAY_RE, (_match, _label: string, url: string) => getDisplayPathFromFileUrl(url))
    .replace(/([:：])\s*\n\s*((?:\/|[A-Za-z]:\/)[^\n]+\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov))/gi, '$1 $2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();

export const getAssistantMessageDisplayText = (content: string): string =>
  stripMediaDisplayTokens(stripMediaFileLinksForDisplay(content));

const extractLocalVideoPathsFromText = (content: string): string[] => {
  const paths: string[] = [];
  const fileLinkRe = new RegExp(MEDIA_FILE_LINK_DISPLAY_RE.source, 'gi');
  let fileLinkMatch: RegExpExecArray | null;
  while ((fileLinkMatch = fileLinkRe.exec(content)) !== null) {
    const url = fileLinkMatch[2];
    if (/\.(?:mp4|webm|mov)(?:\?[^)]*)?$/i.test(url)) {
      paths.push(getDisplayPathFromFileUrl(url));
    }
  }
  const barePathRe = new RegExp(LOCAL_VIDEO_PATH_DISPLAY_RE.source, 'gi');
  let barePathMatch: RegExpExecArray | null;
  while ((barePathMatch = barePathRe.exec(content)) !== null) {
    paths.push(getDisplayPathFromFileUrl(barePathMatch[1]));
  }
  return [...new Set(paths.filter(Boolean))];
};

export const getVideoPathArtifacts = (artifacts: Artifact[] | undefined): Artifact[] => {
  if (!artifacts?.length) return [];
  const result: Artifact[] = [];
  const seen = new Set<string>();
  for (const artifact of artifacts) {
    if (artifact.type !== 'video' || !artifact.filePath) continue;
    const key = normalizeFilePathForDedup(artifact.filePath);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(artifact);
  }
  return result;
};

export const isDuplicateGeneratedVideoAssistantMessage = (
  message: CoworkMessage,
  videoArtifacts: Artifact[],
): boolean => {
  if (videoArtifacts.length === 0) return false;
  const rawContent = message.content || '';
  const textPaths = extractLocalVideoPathsFromText(rawContent);
  if (textPaths.length === 0) return false;

  const artifactPaths = new Set(
    videoArtifacts
      .map(artifact => artifact.filePath)
      .filter((filePath): filePath is string => Boolean(filePath))
      .map(filePath => normalizeFilePathForDedup(filePath)),
  );
  const referencesGeneratedVideo = textPaths.some(filePath => artifactPaths.has(normalizeFilePathForDedup(filePath)));
  if (!referencesGeneratedVideo) return false;

  return GENERATED_VIDEO_TEXT_RE.test(rawContent)
    || MEDIA_TOKEN_MARKER_RE.test(rawContent)
    || PARTIAL_MEDIA_TOKEN_MARKER_RE.test(rawContent);
};

export const getMediaCompletionDisplayText = (
  message: CoworkMessage,
  content: string,
): string | null => {
  if (!hasToolResultMediaAssets(message)) return null;
  const trimmed = content.trim();
  const details = message.metadata?.toolResultDetails as Record<string, unknown> | undefined;
  const status = typeof details?.status === 'string' ? details.status.trim().toLowerCase() : '';
  if (
    !SAVED_GENERATED_MEDIA_RE.test(trimmed) &&
    !GENERATED_MEDIA_SUCCEEDED_RE.test(trimmed) &&
    status !== 'succeeded'
  ) {
    return null;
  }
  return i18nService.t('mediaGenerationComplete');
};

export const isMediaStatusPoll = (group: ToolGroupItem): boolean => {
  const toolName = group.toolUse.metadata?.toolName;
  if (!toolName) return false;
  const normalized = normalizeToolName(toolName);
  if (normalized !== 'lobsteraivideogenerate' && normalized !== 'lobsteraiimagegenerate') return false;
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  return input?.action === 'status' && typeof input?.taskId === 'string';
};

const getMediaStatusDetails = (group: ToolGroupItem): Record<string, unknown> | undefined => {
  const liveDetails = group.toolUse.metadata?.mediaStatusDetails as Record<string, unknown> | undefined;
  const resultDetails = group.toolResult?.metadata?.toolResultDetails as Record<string, unknown> | undefined;
  if (!liveDetails) return resultDetails;
  if (!resultDetails) return liveDetails;
  const livePollCount = typeof liveDetails.pollCount === 'number' ? liveDetails.pollCount : undefined;
  const resultPollCount = typeof resultDetails.pollCount === 'number' ? resultDetails.pollCount : undefined;
  const pollCount = livePollCount == null
    ? resultPollCount
    : resultPollCount == null
      ? livePollCount
      : Math.max(livePollCount, resultPollCount);
  return {
    ...liveDetails,
    ...resultDetails,
    ...(pollCount != null ? { pollCount } : {}),
  };
};

const readMediaPollCount = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined
);

export const getDisplayMediaPollCount = (value: number | undefined): number | undefined => (
  value != null && value > 1 ? value : undefined
);

const getMediaStatusDetailPollCount = (group: ToolGroupItem): number | undefined => {
  const details = getMediaStatusDetails(group);
  return readMediaPollCount(details?.pollCount);
};

const getMediaPollCount = (group: ToolGroupItem): number | undefined => {
  const detailPollCount = getMediaStatusDetailPollCount(group);
  if (detailPollCount == null) return group.mediaPollOrdinal;
  if (group.mediaPollOrdinal == null) return detailPollCount;
  return Math.max(detailPollCount, group.mediaPollOrdinal);
};

export const isMediaGenerateRunning = (group: ToolGroupItem): boolean => {
  const toolName = group.toolUse.metadata?.toolName;
  if (!toolName) return false;
  const normalized = normalizeToolName(toolName);
  if (normalized !== 'lobsteraivideogenerate') return false;
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  const action = input?.action;
  if (action !== 'generate' && action !== undefined) return false;
  if (!group.toolResult) return true;
  const meta = group.toolResult.metadata;
  if (meta?.isStreaming && !meta?.isFinal) return true;
  return false;
};

export const isMediaStatusPollRunning = (group: ToolGroupItem): boolean => {
  if (!isMediaStatusPoll(group)) return false;
  if (!group.toolResult) return true;
  const meta = group.toolResult.metadata;
  if (meta?.isStreaming && !meta?.isFinal) return true;
  return false;
};

const getMediaTaskIdKeys = (info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>): string[] => {
  const keys = [info.taskId, info.upstreamTaskId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim());
  return [...new Set(keys)];
};

const setRetainedMediaPollCount = (
  counts: Map<string, number>,
  info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>,
  pollCount: number | undefined,
): void => {
  const displayPollCount = getDisplayMediaPollCount(pollCount);
  if (displayPollCount == null) return;
  for (const key of getMediaTaskIdKeys(info)) {
    counts.set(key, Math.max(counts.get(key) ?? 0, displayPollCount));
  }
};

export const getRetainedMediaPollCount = (
  info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>,
  retainedCounts?: Map<string, number>,
): number | undefined => {
  if (!retainedCounts) return undefined;
  let pollCount: number | undefined;
  for (const key of getMediaTaskIdKeys(info)) {
    const retained = retainedCounts.get(key);
    if (retained != null) {
      pollCount = Math.max(pollCount ?? 0, retained);
    }
  }
  return getDisplayMediaPollCount(pollCount);
};

export const parseMediaStreamingInfo = (group: ToolGroupItem): MediaStreamingInfo => {
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  const inputTaskId = typeof input?.taskId === 'string' && input.taskId.trim()
    ? input.taskId.trim()
    : undefined;
  const statusFallbackPollCount = input?.action === 'status' ? group.mediaPollOrdinal : undefined;
  const details = getMediaStatusDetails(group);
  const pollCount = getDisplayMediaPollCount(getMediaPollCount(group) ?? statusFallbackPollCount);
  if (details?.taskId || inputTaskId) {
    return {
      taskId: details?.taskId ? String(details.taskId) : inputTaskId,
      upstreamTaskId: details?.upstreamTaskId ? String(details.upstreamTaskId) : undefined,
      ...(pollCount != null ? { pollCount } : {}),
    };
  }
  if (!group.toolResult) {
    return inputTaskId
      ? { taskId: inputTaskId, ...(pollCount != null ? { pollCount } : {}) }
      : {};
  }
  return {};
};

export const collectMediaPollCounts = (items: ConsolidatedItem[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.type === 'media_polling_group') {
      setRetainedMediaPollCount(
        counts,
        { taskId: item.group.taskId, upstreamTaskId: item.group.upstreamTaskId },
        item.group.pollCount,
      );
      continue;
    }
    if (item.type !== 'tool_group') continue;
    const info = parseMediaStreamingInfo(item.group);
    setRetainedMediaPollCount(counts, info, info.pollCount);
  }
  return counts;
};

const extractMediaPollStatus = (poll: ToolGroupItem): string | null => {
  const details = getMediaStatusDetails(poll);
  if (typeof details?.status === 'string' && details.status.trim()) {
    return details.status.trim();
  }
  const result = poll.toolResult;
  if (!result) return null;
  const text = result.content || (result.metadata?.toolResult as string) || '';
  const match = text.match(/^Status:\s*(\S+)/m);
  return match ? match[1] : null;
};

const extractUpstreamTaskId = (poll: ToolGroupItem): string | undefined => {
  const details = getMediaStatusDetails(poll);
  return details?.upstreamTaskId ? String(details.upstreamTaskId) : undefined;
};

const extractMediaPollCount = (poll: ToolGroupItem): number | undefined => {
  return getMediaPollCount(poll);
};

export const consolidateMediaPolling = (
  items: AssistantTurnItem[],
  mediaTaskPresentations?: MediaTaskPresentations,
): ConsolidatedItem[] => {
  const pollsByTaskId = new Map<string, { toolName: string; indices: number[] }>();
  const mediaPollOrdinals = new Map<number, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.type === 'tool_group' && isMediaStatusPoll(item.group)
      && !mediaTaskPresentations?.has(item.group.toolUse.id)) {
      const toolName = item.group.toolUse.metadata!.toolName!;
      const input = item.group.toolUse.metadata!.toolInput as Record<string, string>;
      const taskId = input.taskId;
      const entry = pollsByTaskId.get(taskId);
      if (entry) {
        entry.indices.push(i);
      } else {
        pollsByTaskId.set(taskId, { toolName, indices: [i] });
      }
    }
  }

  for (const { indices } of pollsByTaskId.values()) {
    let cumulativePollCount = 0;
    for (const itemIndex of indices) {
      const group = (items[itemIndex] as { type: 'tool_group'; group: ToolGroupItem }).group;
      const detailPollCount = getMediaStatusDetailPollCount(group);
      const nextPollCount = detailPollCount == null
        ? cumulativePollCount + 1
        : detailPollCount > cumulativePollCount
          ? detailPollCount
          : cumulativePollCount + detailPollCount;
      cumulativePollCount = Math.max(cumulativePollCount, nextPollCount);
      mediaPollOrdinals.set(itemIndex, cumulativePollCount);
    }
  }

  const skipIndices = new Set<number>();
  const insertAfterIndex = new Map<number, MediaPollingGroup>();

  for (const [taskId, { toolName, indices }] of pollsByTaskId) {
    if (indices.length < 2) continue;
    const consolidatedPolls: ToolGroupItem[] = [];
    for (let k = 1; k < indices.length; k++) {
      skipIndices.add(indices[k]);
      const group = (items[indices[k]] as { type: 'tool_group'; group: ToolGroupItem }).group;
      consolidatedPolls.push({
        ...group,
        mediaPollOrdinal: mediaPollOrdinals.get(indices[k]),
      });
    }
    const lastPoll = consolidatedPolls[consolidatedPolls.length - 1];
    let lastStatus = extractMediaPollStatus(lastPoll);
    let isComplete = lastStatus != null && TERMINAL_MEDIA_STATUSES.has(lastStatus);

    if (!isComplete) {
      const escapedTaskId = taskId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const completionPattern = new RegExp(
        `Task ID: ${escapedTaskId}(?=\\s|$)[\\s\\S]*?generation (succeeded|failed|timed out|cancelled)`
        + `|generation (succeeded|failed|timed out|cancelled)[\\s\\S]*?Task ID: ${escapedTaskId}(?=\\s|$)`,
        'i',
      );
      for (const item of items) {
        if (item.type === 'system' || item.type === 'tool_result') {
          const completion = completionPattern.exec(item.message.content);
          if (completion) {
            lastStatus = (completion[1] || completion[2]).toLowerCase().replace('timed out', MediaTaskStatus.Timeout);
            isComplete = true;
            break;
          }
          const details = item.message.metadata?.toolResultDetails as Record<string, unknown> | undefined;
          if (String(details?.taskId) === taskId && details?.status && TERMINAL_MEDIA_STATUSES.has(details.status as string)) {
            lastStatus = String(details.status);
            isComplete = true;
            break;
          }
        }
      }
    }
    const lastIndex = indices[indices.length - 1];
    insertAfterIndex.set(lastIndex, {
      type: 'media_polling_group',
      toolName,
      taskId,
      upstreamTaskId: extractUpstreamTaskId(lastPoll),
      lastStatus,
      pollCount: extractMediaPollCount(lastPoll) ?? indices.length,
      polls: consolidatedPolls,
      isComplete,
    });
  }

  const result: ConsolidatedItem[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!skipIndices.has(i)) {
      const item = items[i];
      const mediaPollOrdinal = mediaPollOrdinals.get(i);
      if (item.type === 'tool_group' && mediaPollOrdinal != null) {
        result.push({
          ...item,
          group: { ...item.group, mediaPollOrdinal },
        });
      } else {
        result.push(item);
      }
    }
    const group = insertAfterIndex.get(i);
    if (group) {
      result.push({ type: 'media_polling_group', group });
    }
  }

  return result;
};

// ── Activity grouping (collapsed consecutive tool/thinking steps) ────────────

export type ActivityChunkEntry = { item: ConsolidatedItem; index: number };

export type ConsolidatedRenderChunk =
  | { kind: 'item'; item: ConsolidatedItem; index: number }
  | { kind: 'activity_group'; entries: ActivityChunkEntry[] };

/**
 * Every run of consecutive work items becomes one activity run, even a run
 * of one, so assistant turns read as light step lines interleaved with text
 * instead of mixing activity runs with raw tool rows.
 */
export const ACTIVITY_GROUP_MIN_ITEMS = 1;

/** Stable React key for a work item, shared by a run and its step lines. */
export const getConsolidatedItemKey = (item: ConsolidatedItem): string => {
  if (item.type === 'media_polling_group') return `media-${item.group.taskId}`;
  if (item.type === 'tool_group') return item.group.toolUse.id;
  return item.message.id;
};

/**
 * Work items that read as intermediate agent activity rather than answer
 * content: tool calls, orphan tool results, and thinking. Media polling
 * groups stay standalone — their indicator carries live progress and a
 * cancel action that must not disappear behind a collapsed header.
 */
export const isActivityConsolidatedItem = (item: ConsolidatedItem): boolean => {
  if (item.type === 'tool_group' || item.type === 'tool_result') {
    return true;
  }
  return item.type === 'assistant' && item.message.metadata?.isThinking === true;
};

const isThinkingConsolidatedItem = (item: ConsolidatedItem): boolean => (
  item.type === 'assistant' && item.message.metadata?.isThinking === true
);

/**
 * Work items that only matter while they run: a wait on a background
 * command's output, or an update of the progress card. Once settled they
 * leave a running turn's window (the next step carries on from them),
 * while the full list still has them. Settled thoughts stay in the window
 * as compact one-line disclosures so they never vanish when the next tool
 * starts.
 */
export const isTransientActivityItem = (item: ConsolidatedItem): boolean => {
  if (item.type !== 'tool_group') return false;
  const rawName = item.group.toolUse.metadata?.toolName;
  return isPlanToolName(typeof rawName === 'string' ? rawName : undefined)
    || isProcessOutputCheck(item.group);
};

/** How many of its latest steps a running turn keeps on screen. */
export const ACTIVITY_LIVE_WINDOW_STEPS = 5;

export type LiveActivityWindow = {
  /** Everything before the window, folded behind one "earlier steps" line. */
  earlier: ActivityChunkEntry[];
  /** How many work steps (not thoughts or waits) that line folds away. */
  earlierStepCount: number;
  /** The latest work steps with their thoughts, plus the tail if it is transient. */
  recent: ActivityChunkEntry[];
};

/**
 * What a running turn's tail run shows: its latest work steps together with
 * the thoughts that drove them, while everything older folds behind a single
 * "earlier steps" line so a long run does not grow without bound. Settled
 * transient waits/plan updates drop out of the window, while the tail item
 * always stays so what the agent is doing right now never disappears.
 */
export const getLiveActivityWindow = (
  entries: ActivityChunkEntry[],
  maxSteps: number = ACTIVITY_LIVE_WINDOW_STEPS,
): LiveActivityWindow => {
  const workSteps = entries.filter(
    (entry) => !isTransientActivityItem(entry.item) && !isThinkingConsolidatedItem(entry.item),
  );
  const earlierStepCount = Math.max(0, workSteps.length - maxSteps);
  let windowStart = 0;
  if (earlierStepCount > 0) {
    windowStart = entries.indexOf(workSteps[earlierStepCount]);
    // Keep thoughts that directly led into the first visible step attached
    // to it instead of hiding them behind "earlier steps".
    while (windowStart > 0 && isThinkingConsolidatedItem(entries[windowStart - 1].item)) {
      windowStart -= 1;
    }
  }
  const earlier = earlierStepCount > 0 ? entries.slice(0, windowStart) : [];
  const lastEntry = entries[entries.length - 1];
  const recent = entries
    .slice(windowStart)
    .filter((entry) => !isTransientActivityItem(entry.item) || entry === lastEntry);
  return { earlier, earlierStepCount, recent };
};

export const chunkConsolidatedItemsForDisplay = (
  items: ConsolidatedItem[],
  isGroupable: (item: ConsolidatedItem, index: number) => boolean = isActivityConsolidatedItem,
): ConsolidatedRenderChunk[] => {
  const chunks: ConsolidatedRenderChunk[] = [];
  let pending: ActivityChunkEntry[] = [];

  const flushPending = () => {
    if (pending.length === 0) return;
    if (pending.length >= ACTIVITY_GROUP_MIN_ITEMS) {
      chunks.push({ kind: 'activity_group', entries: pending });
    } else {
      for (const entry of pending) {
        chunks.push({ kind: 'item', item: entry.item, index: entry.index });
      }
    }
    pending = [];
  };

  items.forEach((item, index) => {
    if (isGroupable(item, index)) {
      pending.push({ item, index });
      return;
    }
    flushPending();
    chunks.push({ kind: 'item', item, index });
  });
  flushPending();
  return chunks;
};

/**
 * Where the turn's final answer begins: the trailing run of plain assistant
 * text (and system notices) at the end of the chunk list. Everything before
 * it is intermediate process that folds away once the turn completes.
 */
export const getTurnAnswerStartIndex = (chunks: ConsolidatedRenderChunk[]): number => {
  let index = chunks.length;
  while (index > 0) {
    const chunk = chunks[index - 1];
    if (chunk.kind !== 'item') break;
    const item = chunk.item;
    // Reconnect and auto-compaction rows are mid-turn process details and fold away with the steps around them.
    const isAnswerItem = (
      item.type === 'system'
      && !isModelReconnectMessage(item.message)
      && !isAutoContextCompactionMessage(item.message)
    )
      || (item.type === 'assistant' && item.message.metadata?.isThinking !== true);
    if (!isAnswerItem) break;
    index -= 1;
  }
  return index;
};

/**
 * Whether a non-streaming turn's process may fold behind the duration line.
 * Folding requires both a process to hide and a visible trailing answer —
 * a turn that still ends with work items (e.g. waiting for subagents to
 * hand control back, or the gap before the parent run resumes afterwards)
 * has produced no result yet, and folding it would leave only an empty
 * duration line that reads as a failure.
 */
export const canFoldTurnProcess = (
  chunks: ConsolidatedRenderChunk[],
  answerStartIndex: number,
): boolean => answerStartIndex > 0 && answerStartIndex < chunks.length;

/**
 * Whether a settled activity run should fold behind a summary header.
 * Folding requires at least two tool/non-thinking steps; runs that contain
 * only thinking or a single tool step render directly so clicking the tool
 * opens its detail instead of repeating the same label inside a fold.
 */
export const shouldFoldActivityGroup = (items: ConsolidatedItem[]): boolean => {
  let toolStepCount = 0;
  for (const item of items) {
    if (item.type === 'assistant') continue;
    toolStepCount += 1;
    if (toolStepCount > 1) return true;
  }
  return false;
};

/**
 * Strip a leading `<signature>...</signature>` block emitted by some reasoning
 * models before extracting user-facing preview text.
 */
const stripLeadingThinkingSignature = (text: string): string => {
  if (!text.startsWith('<signature>')) return text;
  const closingTag = '</signature>';
  const end = text.indexOf(closingTag, '<signature>'.length);
  if (end === -1) return '';
  return text.slice(end + closingTag.length).replace(/^(?:\r?\n)+/, '');
};

const THINKING_SUMMARY_MAX_CHARS = 160;

/**
 * Single-line preview for a settled, collapsed thinking row (DSH ReasoningRow
 * style): the first non-empty line with bold markers and heading hashes stripped.
 */
export const getThinkingFirstLineSummary = (content: string): string | null => {
  const cleaned = stripLeadingThinkingSignature(content);
  if (!cleaned) return null;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine
      .replace(/\*\*/g, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (line) {
      return truncatePreview(line, THINKING_SUMMARY_MAX_CHARS);
    }
  }
  return null;
};

export type ActivityGroupSummary = {
  stepCount: number;
};

const getActivityItemStepCount = (item: ConsolidatedItem): number => {
  if (item.type === 'media_polling_group') {
    return Math.max(1, item.group.polls.length);
  }
  return 1;
};

export const getActivityGroupSummary = (items: ConsolidatedItem[]): ActivityGroupSummary => {
  let stepCount = 0;
  for (const item of items) {
    stepCount += getActivityItemStepCount(item);
  }
  return { stepCount };
};

const READ_TOOL_NAMES = new Set(['read', 'readfile']);
const WRITE_TOOL_NAMES = new Set(['write', 'writefile']);
const EDIT_ONLY_TOOL_NAMES = new Set(['edit', 'editfile', 'multiedit', 'applypatch']);
const EDIT_TOOL_NAMES = new Set([...WRITE_TOOL_NAMES, ...EDIT_ONLY_TOOL_NAMES]);

const getFileBasename = (value: string): string => {
  const normalized = value.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
};

const outcomeLabels = {
  [ToolOutcome.Failed]: ['coworkToolFailed', 'coworkReadImageFailed', 'coworkStepsFailed'],
  [ToolOutcome.Cancelled]: ['coworkToolStopped', 'coworkReadImageStopped', 'coworkStepsStopped'],
  [ToolOutcome.Interrupted]: ['coworkToolInterrupted', 'coworkReadImageInterrupted', 'coworkStepsInterrupted'],
  [ToolOutcome.NotStarted]: ['coworkToolNotStarted', 'coworkReadImageNotStarted', 'coworkStepsNotStarted'],
  [ToolOutcome.Incomplete]: ['coworkToolIncomplete', 'coworkReadImageIncomplete', 'coworkStepsIncomplete'],
} as const;

type ActivityCategoryCounts = {
  otherOutcomes: Map<keyof typeof outcomeLabels, number>;
  commands: number;
  reads: number;
  edits: number;
  modifiedFiles: number;
  failedEdits: number;
  incompleteEdits: number;
  tools: number;
  thinking: number;
};

/**
 * Steps that support other work rather than being work of their own: plan
 * updates, and waits on a command that is already counted.
 */
const isAuxiliaryActivityStep = (item: ConsolidatedItem): boolean => (
  item.type === 'tool_group' && isTransientActivityItem(item)
);

const countActivityCategories = (items: ConsolidatedItem[]): ActivityCategoryCounts => {
  const counts: ActivityCategoryCounts = {
    otherOutcomes: new Map(),
    commands: 0, reads: 0, edits: 0, modifiedFiles: 0, failedEdits: 0, incompleteEdits: 0, tools: 0, thinking: 0,
  };
  const modifiedFiles = new Set<string>();
  for (const item of items) {
    if (isAuxiliaryActivityStep(item)) continue;
    const outcome = activityToolOutcome(item);
    if (outcome !== ToolOutcome.Succeeded) {
      const edit = getActivityStepKind(item) === ActivityStepKind.Edit;
      if (edit && outcome === ToolOutcome.Failed) counts.failedEdits++;
      else if (edit && outcome === ToolOutcome.Incomplete) counts.incompleteEdits++;
      else counts.otherOutcomes.set(outcome, (counts.otherOutcomes.get(outcome) ?? 0) + 1);
      continue;
    }
    if (item.type === 'tool_group') {
      const rawName = item.group.toolUse.metadata?.toolName;
      const normalized = typeof rawName === 'string' ? normalizeToolName(rawName) : '';
      if (isBashLikeToolName(typeof rawName === 'string' ? rawName : undefined)) {
        counts.commands += 1;
      } else if (READ_TOOL_NAMES.has(normalized)) {
        counts.reads += 1;
      } else if (EDIT_TOOL_NAMES.has(normalized)) {
        const path = getToolInputString(item.group.toolUse.metadata?.toolInput ?? {}, FILE_PATH_INPUT_KEYS);
        if (path) modifiedFiles.add(normalizeFilePathForDedup(path));
        else counts.edits += 1;
      } else {
        counts.tools += 1;
      }
      continue;
    }
    if (item.type === 'media_polling_group') {
      counts.tools += Math.max(1, item.group.polls.length);
      continue;
    }
    if (item.type === 'tool_result') {
      counts.tools += 1;
      continue;
    }
    counts.thinking += 1;
  }
  counts.modifiedFiles = modifiedFiles.size;
  return counts;
};

/**
 * Natural-language summary for a collapsed activity group, e.g.
 * "运行了 3 个命令、读取了 2 个文件" / "Ran 3 commands, read 2 files".
 * Compact keeps the count even for one step so a file name or command
 * doesn't appear as soon as the tool finishes. Other views name the step.
 */
export const getActivityGroupHeaderLabel = (items: ConsolidatedItem[], compact = false): string => {
  const allSteps = items.filter((item) => item.type !== 'assistant');
  const workSteps = allSteps.filter((item) => !isAuxiliaryActivityStep(item));
  // A run of nothing but plan updates or output waits still names its last one.
  if (!workSteps.length && allSteps.length) {
    return getActivityStepDoneLabel(allSteps[allSteps.length - 1]);
  }
  if (!compact && workSteps.length === 1) {
    return getActivityStepDoneLabel(workSteps[0]);
  }
  const counts = countActivityCategories(items);
  const segment = (count: number, oneKey: string, manyKey: string): string =>
    i18nService.t(count === 1 ? oneKey : manyKey).replace('{count}', String(count));

  const segments: string[] = [];
  if (counts.commands > 0) {
    segments.push(segment(counts.commands, 'coworkActivitySegmentCommand', 'coworkActivitySegmentCommands'));
  }
  if (counts.reads > 0) {
    segments.push(segment(counts.reads, 'coworkActivitySegmentFileRead', 'coworkActivitySegmentFilesRead'));
  }
  if (counts.edits > 0) {
    segments.push(segment(counts.edits, 'coworkActivitySegmentEdit', 'coworkActivitySegmentEdits'));
  }
  if (counts.modifiedFiles > 0) {
    segments.push(segment(counts.modifiedFiles, 'coworkActivitySegmentFileModified', 'coworkActivitySegmentFilesModified'));
  }
  if (counts.failedEdits > 0) {
    segments.push(segment(counts.failedEdits, 'coworkActivitySegmentEditFailed', 'coworkActivitySegmentEditsFailed'));
  }
  if (counts.incompleteEdits > 0) {
    segments.push(i18nService.t('coworkActivityIncompleteEditGeneric'));
  }
  if (counts.tools > 0) {
    segments.push(segment(counts.tools, 'coworkActivitySegmentTool', 'coworkActivitySegmentTools'));
  }
  for (const [outcome, count] of counts.otherOutcomes) {
    segments.push(i18nService.t(outcomeLabels[outcome][2]).replace('{count}', String(count)));
  }
  if (segments.length === 0) {
    return i18nService.t('coworkActivityThoughtProcess');
  }
  const joined = segments.join(i18nService.t('coworkActivitySegmentSeparator'));
  return joined.charAt(0).toUpperCase() + joined.slice(1);
};

const SHELL_COMMAND_DESCRIPTION_MAX_CHARS = 80;

/**
 * Plain-language summary the model attached to a shell call (the exec
 * tool's `description` argument, e.g. "检查 Node.js 版本"). Step labels show
 * it instead of the raw command, which reads as noise to office users; the
 * command itself stays one click away in the step detail.
 */
export const getShellCommandDescription = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): string | null => {
  if (!isBashLikeToolName(rawToolName) || !toolInput) return null;
  const description = toTrimmedString(toolInput.description);
  return description
    ? truncatePreview(description.replace(/\s+/g, ' '), SHELL_COMMAND_DESCRIPTION_MAX_CHARS)
    : null;
};

export type ActivityStepDisplay = { name: string; summary: string | null };

/**
 * Compact one-line row label for a tool step; file tools show just the
 * basename, and a described shell call reads as its summary alone.
 */
export const getToolStepDisplay = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): ActivityStepDisplay => {
  const commandDescription = getShellCommandDescription(rawToolName, toolInput);
  if (commandDescription) {
    return { name: commandDescription, summary: null };
  }
  const name = getToolDisplayName(rawToolName);
  let summary = getToolInputSummary(rawToolName, toolInput);
  if (summary) {
    const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
    if (READ_TOOL_NAMES.has(normalized) || EDIT_TOOL_NAMES.has(normalized)) {
      summary = getFileBasename(summary);
    }
    summary = truncatePreview(summary.split('\n')[0].trim(), 96);
  }
  return { name, summary: summary ?? null };
};

export const getActivityStepDisplay = (item: ConsolidatedItem): ActivityStepDisplay => {
  if (item.type === 'tool_group') {
    const rawName = item.group.toolUse.metadata?.toolName;
    return getToolStepDisplay(
      typeof rawName === 'string' ? rawName : undefined,
      item.group.toolUse.metadata?.toolInput,
    );
  }
  if (item.type === 'media_polling_group') {
    return { name: getToolDisplayName(item.group.toolName), summary: null };
  }
  if (item.type === 'tool_result') {
    return { name: i18nService.t('coworkToolResult'), summary: null };
  }
  return { name: i18nService.t('reasoning'), summary: null };
};

/**
 * Live header text while the current step is still running: a verb phrase
 * mirroring the Claude Code app ("Editing Settings.tsx", "正在读取 notes.md");
 * shell steps show the model's plain-language summary of the command.
 */
export const getActivityCurrentActionText = (item: ConsolidatedItem): string => {
  if (item.type === 'assistant') {
    return i18nService.t('coworkActivityThinkingNow');
  }
  const mediaToolName = item.type === 'media_polling_group'
    ? item.group.toolName
    : item.type === 'tool_group' && isMediaStatusPoll(item.group)
      ? item.group.toolUse.metadata?.toolName
      : null;
  if (typeof mediaToolName === 'string') {
    const isVideo = normalizeToolName(mediaToolName) === 'lobsteraivideogenerate';
    return i18nService.t(isVideo ? 'mediaGeneratingVideo' : 'mediaGeneratingImage');
  }
  if (item.type === 'tool_group') {
    const rawName = item.group.toolUse.metadata?.toolName;
    const toolName = typeof rawName === 'string' ? rawName : undefined;
    const normalized = toolName ? normalizeToolName(toolName) : '';
    if (normalized === 'sessionsyield') {
      return i18nService.t('coworkActivityLiveWaitSubagents');
    }
    if (normalized === 'sessionsspawn') {
      return i18nService.t('coworkActivityLiveSpawnSubagent');
    }
    // While its arguments stream the file is not named yet; the step reads
    // as the write or edit it is, matching the status line below the turn.
    if (item.group.toolUse.metadata?.isGenerating) {
      return i18nService.t(
        WRITE_TOOL_NAMES.has(normalized) ? 'coworkActivityLiveWriteGeneric' : 'coworkActivityLiveEditGeneric',
      );
    }
    const toolInput = item.group.toolUse.metadata?.toolInput;
    // A shell step never names its raw command here; that lives in the detail.
    if (isBashLikeToolName(toolName)) {
      return getShellCommandDescription(toolName, toolInput)
        ?? i18nService.t('coworkActivityLiveCommandGeneric');
    }
    const descriptiveLabel = getDescriptiveStepLabel(item.group, true);
    if (descriptiveLabel) return descriptiveLabel;
    const { summary } = getToolStepDisplay(toolName, toolInput);
    const verb = (templateKey: string, genericKey: string): string => (
      summary
        ? i18nService.t(templateKey).replace('{target}', summary)
        : i18nService.t(genericKey)
    );
    if (READ_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveRead', 'coworkActivityLiveReadGeneric');
    }
    if (WRITE_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveWrite', 'coworkActivityLiveWriteGeneric');
    }
    if (EDIT_ONLY_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveEdit', 'coworkActivityLiveEditGeneric');
    }
    return i18nService.t('coworkActivityLiveTool').replace('{target}', getToolDisplayName(toolName));
  }
  const { name, summary } = getActivityStepDisplay(item);
  return summary ? `${name} ${summary}` : name;
};

/** Live +N/-M counts of a tool call whose arguments are still being generated. */
export const getLiveEditDiff = (message: CoworkMessage): { added: number; removed: number } | null => {
  if (!message.metadata?.isGenerating) return null;
  const diff = message.metadata.liveEditDiff;
  if (!diff || typeof diff.added !== 'number' || typeof diff.removed !== 'number') return null;
  return { added: diff.added, removed: diff.removed };
};

export type ActivityLiveDetail =
  | { kind: 'reasoning'; text: string }
  | { kind: 'output'; text: string };

const ACTIVITY_LIVE_DETAIL_MAX_CHARS = 220;

const getTextTail = (value: string, maxChars: number): string => {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed.length <= maxChars ? collapsed : `…${collapsed.slice(-maxChars)}`;
};

const getLastNonEmptyLine = (value: string): string => {
  const lines = value.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (line) return line;
  }
  return '';
};

/**
 * Muted line under the live activity header showing what the running step
 * is doing right now: the tail of streaming reasoning, or the latest line a
 * command printed. It keeps the screen moving through the two longest
 * silent stretches of a run. Null when the header already says it all.
 */
export const getActivityLiveDetail = (item: ConsolidatedItem): ActivityLiveDetail | null => {
  if (item.type === 'assistant') {
    if (!item.message.metadata?.isThinking) return null;
    const text = getTextTail(item.message.content, ACTIVITY_LIVE_DETAIL_MAX_CHARS);
    return text ? { kind: 'reasoning', text } : null;
  }
  if (item.type !== 'tool_group' || !item.group.toolResult) return null;
  const rawName = item.group.toolUse.metadata?.toolName;
  if (!isBashLikeToolName(typeof rawName === 'string' ? rawName : undefined)) return null;
  const line = getLastNonEmptyLine(normalizeToolResultText(getToolResultRawText(item.group.toolResult)));
  return line ? { kind: 'output', text: truncatePreview(line, ACTIVITY_LIVE_DETAIL_MAX_CHARS) } : null;
};

/**
 * Whether a work item still carries its own running state: a tool step with
 * no result or a result that is still streaming, media generation in flight,
 * or an assistant message that is still streaming.
 */
export const isActivityItemLive = (item: ConsolidatedItem): boolean => {
  if (item.type === 'tool_group') {
    return !isToolGroupSettled(item.group)
      || isMediaGenerateRunning(item.group)
      || isMediaStatusPollRunning(item.group);
  }
  if (item.type === 'media_polling_group') {
    return !item.group.isComplete;
  }
  return item.type === 'assistant' && Boolean(item.message.metadata?.isStreaming);
};

/**
 * Identity and length of a still-streaming thought or reply, or null for
 * anything else. It changes whenever that text grows, so a stall timer keyed
 * on it measures how long the model has gone without writing more of it.
 */
export const getStreamingTextSignature = (item: ConsolidatedItem | null): string | null => {
  if (!item || item.type !== 'assistant' || !item.message.metadata?.isStreaming) return null;
  return `${item.message.id}:${item.message.content.length}`;
};

/**
 * A file step shown while its arguments were still streaming whose tool never
 * started: the run stopped mid-generation, so nothing was written. Once the
 * turn is no longer running it has nothing left to show.
 */
export const isAbandonedToolPlaceholder = (item: AssistantTurnItem): boolean => (
  item.type === 'tool_group'
  && item.group.toolUse.metadata?.isGenerating === true
  && !item.group.toolResult
);

const FILE_SEARCH_TOOL_NAMES = new Set(['glob', 'grep', 'find', 'ls', 'search', 'searchfiles', 'filesearch', 'listdir']);
const WEB_SEARCH_TOOL_NAMES = new Set(['websearch', 'searchweb']);
const WEB_FETCH_TOOL_NAMES = new Set(['webfetch', 'fetch', 'fetchurl', 'fetchpage']);
const BROWSER_TOOL_NAMES = new Set(['browser', 'agentbrowser']);
const MEMORY_TOOL_NAMES = new Set(['memorysearch', 'memoryget']);
const ASK_USER_TOOL_NAMES = new Set(['askuser', 'askuserquestion', 'btw']);
const SUBAGENT_IO_TOOL_NAMES = new Set(['sessionssend', 'sessionsread', 'sessionshistory', 'sessionslist', 'sessionsresume']);
const MESSAGE_TOOL_NAMES = new Set(['message', 'sendmessage']);
const IMAGE_VIEW_TOOL_NAMES = new Set(['image', 'viewimage', 'readimage']);
const FILE_PATH_INPUT_KEYS = ['file_path', 'path', 'filePath', 'target_file', 'targetFile'];

/** Reads under a skills directory are the agent studying its instructions, not the user's files. */
const isSkillInstructionPath = (value: string | null): boolean => (
  value !== null && /(^|[\\/])skills[\\/]/i.test(value)
);

/** The built-in web search, or an MCP search tool such as `tavily__tavily_search`. */
const isWebSearchToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  if (WEB_SEARCH_TOOL_NAMES.has(normalizeToolName(toolName))) return true;
  return isMcpToolName(toolName) && normalizeToolName(getMcpToolActionName(toolName)).includes('search');
};

const SEARCH_QUERY_INPUT_KEYS = ['query', 'q', 'searchQuery', 'keyword', 'keywords'];
const ACTIVITY_TARGET_MAX_CHARS = 40;

const getWebSearchQuery = (
  toolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): string | null => {
  if (!toolInput || !isWebSearchToolName(toolName)) return null;
  const query = getToolInputString(toolInput, SEARCH_QUERY_INPUT_KEYS);
  if (query) {
    return truncatePreview(query.replace(/\s+/g, ' ').trim(), ACTIVITY_TARGET_MAX_CHARS);
  }
  if (Array.isArray(toolInput.queries)) {
    const queries = toolInput.queries
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map(item => item.replace(/\s+/g, ' ').trim());
    if (queries.length > 0) {
      return truncatePreview(queries.join(' / '), ACTIVITY_TARGET_MAX_CHARS);
    }
  }
  return null;
};

const getWebFetchHost = (toolInput: Record<string, unknown> | undefined): string | null => {
  const url = toolInput ? getToolInputString(toolInput, ['url']) : null;
  if (!url) return null;
  try {
    return new URL(url.trim()).host || null;
  } catch {
    return truncatePreview(url.trim(), ACTIVITY_TARGET_MAX_CHARS);
  }
};

/** Images a view-image call looks at: OpenClaw's view_image takes `paths`, older tools one path. */
const getViewedImagePaths = (toolInput: Record<string, unknown> | undefined): string[] => {
  if (!toolInput) return [];
  if (Array.isArray(toolInput.paths)) {
    return toolInput.paths.filter((path): path is string => typeof path === 'string' && path.trim() !== '');
  }
  const path = getToolInputString(toolInput, ['path', 'file_path', 'filePath', 'url']);
  return path ? [path] : [];
};

/**
 * Wording for steps whose generic "使用了 <tool>" line would hide what they
 * did: plan updates, checks on a background command, web searches and
 * fetches, image views. Present tense while the step runs, past tense once
 * it is done; null for every other step.
 */
const getDescriptiveStepLabel = (group: ToolGroupItem, isLive: boolean): string | null => {
  const rawName = group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  if (!toolName) return null;
  const normalized = normalizeToolName(toolName);
  const toolInput = group.toolUse.metadata?.toolInput;
  const pick = (liveKey: string, doneKey: string): string => i18nService.t(isLive ? liveKey : doneKey);

  if (isPlanToolName(toolName)) {
    const plan = isLive ? null : parseActivityPlan(toolName, toolInput);
    if (!plan || plan.steps.length === 0) return pick('coworkActivityStatusTodo', 'coworkActivityDonePlan');
    const doneCount = plan.steps.filter((step) => step.status === 'completed').length;
    return i18nService.t('coworkActivityDonePlanProgress')
      .replace('{done}', String(doneCount))
      .replace('{total}', String(plan.steps.length));
  }
  if (PROCESS_TOOL_NAMES.has(normalized)) {
    return isProcessOutputCheck(group)
      ? pick('coworkActivityStatusCommandOutput', 'coworkActivityDoneProcessOutput')
      : pick('coworkActivityLiveProcess', 'coworkActivityDoneProcess');
  }
  const query = getWebSearchQuery(toolName, toolInput);
  if (query) {
    return pick('coworkActivityLiveSearch', 'coworkActivityDoneSearch').replace('{target}', query);
  }
  if (WEB_FETCH_TOOL_NAMES.has(normalized)) {
    const host = getWebFetchHost(toolInput);
    return host
      ? pick('coworkActivityLiveWebFetch', 'coworkActivityDoneWebFetch').replace('{target}', host)
      : pick('coworkActivityLiveWebFetchGeneric', 'coworkActivityDoneWebFetchGeneric');
  }
  if (IMAGE_VIEW_TOOL_NAMES.has(normalized)) {
    const paths = getViewedImagePaths(toolInput);
    if (paths.length > 1) {
      return pick('coworkActivityLiveViewImages', 'coworkActivityDoneViewImages').replace('{count}', String(paths.length));
    }
    return paths.length === 1
      ? pick('coworkActivityLiveViewImage', 'coworkActivityDoneViewImage').replace('{target}', getFileBasename(paths[0]))
      : pick('coworkActivityLiveViewImageGeneric', 'coworkActivityDoneViewImageGeneric');
  }
  return null;
};

/**
 * Short phrase for the status line describing what the running step is
 * doing right now ("Running a command", "Reading skill instructions").
 * Unlike getActivityCurrentActionText it never names the target, because
 * the activity header above already does.
 */
export const getActivityLiveStatusText = (item: ConsolidatedItem): string => {
  if (item.type === 'assistant') {
    return i18nService.t(item.message.metadata?.isThinking ? 'coworkThinking' : 'coworkActivityStatusReplying');
  }
  if (item.type === 'media_polling_group') {
    return i18nService.t(
      normalizeToolName(item.group.toolName) === 'lobsteraivideogenerate' ? 'mediaGeneratingVideo' : 'mediaGeneratingImage',
    );
  }
  if (item.type !== 'tool_group') {
    return i18nService.t('coworkActivityStatusTool');
  }
  const rawName = item.group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  const normalized = toolName ? normalizeToolName(toolName) : '';
  if (normalized === 'lobsteraivideogenerate') {
    return i18nService.t(parseMediaStreamingInfo(item.group).taskId ? 'mediaGeneratingVideo' : 'mediaTaskPreparing');
  }
  if (normalized === 'lobsteraiimagegenerate') {
    return i18nService.t(parseMediaStreamingInfo(item.group).taskId ? 'mediaGeneratingImage' : 'mediaTaskPreparing');
  }
  const toolInput = item.group.toolUse.metadata?.toolInput;
  if (item.group.toolUse.metadata?.isGenerating) {
    return i18nService.t(
      WRITE_TOOL_NAMES.has(normalized) ? 'coworkActivityStatusWriting' : 'coworkActivityStatusEditing',
    );
  }
  if (isBashLikeToolName(toolName)) return i18nService.t('coworkActivityStatusCommand');
  if (PROCESS_TOOL_NAMES.has(normalized)) {
    return i18nService.t(
      isProcessOutputCheck(item.group)
        || (normalized === NormalizedJobToolName.Process && !getToolInputString(toolInput ?? {}, ['action']))
        ? 'coworkActivityStatusCommandOutput'
        : 'coworkActivityLiveProcess',
    );
  }
  if (READ_TOOL_NAMES.has(normalized)) {
    const path = toolInput ? getToolInputString(toolInput, FILE_PATH_INPUT_KEYS) : null;
    return i18nService.t(isSkillInstructionPath(path) ? 'coworkActivityStatusReadingSkill' : 'coworkActivityStatusReading');
  }
  if (WRITE_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusWriting');
  if (EDIT_ONLY_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusEditing');
  if (FILE_SEARCH_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusSearchingFiles');
  if (isWebSearchToolName(toolName)) return i18nService.t('coworkActivityStatusSearchingWeb');
  if (WEB_FETCH_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusFetchingWeb');
  if (BROWSER_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusBrowser');
  if (MEMORY_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusMemory');
  if (isPlanToolName(toolName)) return i18nService.t('coworkActivityStatusTodo');
  if (ASK_USER_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusAsking');
  if (isCronToolName(toolName)) return i18nService.t('coworkActivityStatusCron');
  if (normalized === 'sessionsspawn') return i18nService.t('coworkActivityLiveSpawnSubagent');
  if (normalized === 'sessionsyield') return i18nService.t('coworkActivityLiveWaitSubagents');
  if (SUBAGENT_IO_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusSubagentIo');
  if (MESSAGE_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusMessaging');
  if (IMAGE_VIEW_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusViewingImage');
  return i18nService.t('coworkProcessing');
};

const MEDIA_GENERATE_TOOL_NAMES = new Set(['lobsteraivideogenerate', 'lobsteraiimagegenerate']);
const SUBAGENT_TOOL_NAMES = new Set(['sessionsspawn', 'sessionsyield', ...SUBAGENT_IO_TOOL_NAMES]);

/** Which icon a step line leads with. */
export const getActivityStepKind = (item: ConsolidatedItem): ActivityStepKind => {
  if (item.type === 'assistant') return ActivityStepKind.Thinking;
  if (item.type === 'media_polling_group') return ActivityStepKind.Media;
  if (item.type !== 'tool_group') return ActivityStepKind.Tool;
  const rawName = item.group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  const normalized = toolName ? normalizeToolName(toolName) : '';
  if (isBashLikeToolName(toolName) || PROCESS_TOOL_NAMES.has(normalized)) return ActivityStepKind.Command;
  if (READ_TOOL_NAMES.has(normalized)) return ActivityStepKind.Read;
  if (EDIT_TOOL_NAMES.has(normalized)) return ActivityStepKind.Edit;
  if (FILE_SEARCH_TOOL_NAMES.has(normalized) || MEMORY_TOOL_NAMES.has(normalized)) return ActivityStepKind.Search;
  if (
    isWebSearchToolName(toolName)
    || WEB_FETCH_TOOL_NAMES.has(normalized)
    || BROWSER_TOOL_NAMES.has(normalized)
  ) {
    return ActivityStepKind.Web;
  }
  if (MEDIA_GENERATE_TOOL_NAMES.has(normalized) || IMAGE_VIEW_TOOL_NAMES.has(normalized)) return ActivityStepKind.Media;
  if (SUBAGENT_TOOL_NAMES.has(normalized)) return ActivityStepKind.Agent;
  if (isPlanToolName(toolName)) return ActivityStepKind.Todo;
  if (isCronToolName(toolName)) return ActivityStepKind.Schedule;
  return ActivityStepKind.Tool;
};

/**
 * Icon for a folded run's summary line: the kind its label leads with
 * (commands, then file reads, then edits, as getActivityGroupHeaderLabel
 * orders them), else the first other tool step's kind.
 */
export const getActivityGroupStepKind = (items: ConsolidatedItem[]): ActivityStepKind => {
  // Plan updates and output checks lead only a run that has nothing else,
  // matching getActivityGroupHeaderLabel, which does not count them.
  const workItems = items.filter((item) => !isAuxiliaryActivityStep(item));
  const kinds = (workItems.some((item) => item.type !== 'assistant') ? workItems : items)
    .map(getActivityStepKind);
  const leadKind = [ActivityStepKind.Command, ActivityStepKind.Read, ActivityStepKind.Edit]
    .find((kind) => kinds.includes(kind));
  return leadKind ?? kinds.find((kind) => kind !== ActivityStepKind.Thinking) ?? ActivityStepKind.Thinking;
};

/**
 * Past-tense phrase for one finished step on its own line ("读取了 App.tsx",
 * "Read App.tsx"): the settled counterpart of getActivityCurrentActionText.
 */
export const getActivityStepDoneLabel = (item: ConsolidatedItem): string => {
  if (item.type === 'assistant') {
    return i18nService.t('coworkActivityThoughtProcess');
  }
  const outcome = activityToolOutcome(item);
  if (outcome !== ToolOutcome.Succeeded) {
    const raw = item.type === 'tool_group' ? item.group.toolUse.metadata?.toolName
      : item.type === 'media_polling_group' ? item.group.toolName : item.message.metadata?.toolName;
    const name = typeof raw === 'string' ? raw : undefined;
    const normalized = normalizeToolName(name ?? '');
    if (item.type === 'tool_group' && EDIT_TOOL_NAMES.has(normalized)
      && (outcome === ToolOutcome.Failed || outcome === ToolOutcome.Incomplete)) {
      const { summary } = getToolStepDisplay(name, item.group.toolUse.metadata?.toolInput);
      const failed = outcome === ToolOutcome.Failed;
      if (!summary) return i18nService.t(failed ? 'coworkActivityFailedEditGeneric' : 'coworkActivityIncompleteEditGeneric');
      return i18nService.t(failed ? 'coworkActivityFailedEdit' : 'coworkActivityIncompleteEdit').replace('{target}', summary);
    }
    const [generic, image] = outcomeLabels[outcome];
    if (IMAGE_VIEW_TOOL_NAMES.has(normalized)) return i18nService.t(image);
    return i18nService.t(generic).replace('{target}', name ? getToolDisplayName(name) : i18nService.t('coworkToolStep'));
  }
  if (item.type === 'media_polling_group') {
    return i18nService.t(
      normalizeToolName(item.group.toolName) === 'lobsteraivideogenerate' ? 'coworkActivityDoneVideo' : 'coworkActivityDoneImage',
    );
  }
  if (item.type !== 'tool_group') {
    return getActivityStepDisplay(item).name;
  }
  const rawName = item.group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  const normalized = toolName ? normalizeToolName(toolName) : '';
  if (normalized === 'lobsteraivideogenerate') return i18nService.t('coworkActivityDoneVideo');
  if (normalized === 'lobsteraiimagegenerate') return i18nService.t('coworkActivityDoneImage');
  if (normalized === 'sessionsspawn') return i18nService.t('coworkActivityDoneSpawnSubagent');
  if (normalized === 'sessionsyield') return i18nService.t('coworkToolWaitingSubagents');
  const toolInput = item.group.toolUse.metadata?.toolInput;
  if (isBashLikeToolName(toolName)) {
    return getShellCommandDescription(toolName, toolInput)
      ?? i18nService.t('coworkActivityDoneCommandGeneric');
  }
  const descriptiveLabel = getDescriptiveStepLabel(item.group, false);
  if (descriptiveLabel) return descriptiveLabel;
  const { summary } = getToolStepDisplay(toolName, toolInput);
  const verb = (templateKey: string, genericKey: string): string => (
    summary
      ? i18nService.t(templateKey).replace('{target}', summary)
      : i18nService.t(genericKey)
  );
  if (READ_TOOL_NAMES.has(normalized)) return verb('coworkActivityDoneRead', 'coworkActivityDoneReadGeneric');
  if (WRITE_TOOL_NAMES.has(normalized)) return verb('coworkActivityDoneWrite', 'coworkActivityDoneWriteGeneric');
  if (EDIT_ONLY_TOOL_NAMES.has(normalized)) return verb('coworkActivityDoneEdit', 'coworkActivityDoneEditGeneric');
  return i18nService.t('coworkActivityDoneTool').replace('{target}', getToolDisplayName(toolName));
};
