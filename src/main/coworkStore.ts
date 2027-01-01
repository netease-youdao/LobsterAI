import Database from 'better-sqlite3';
import crypto from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import {
  AgentId,
  AgentModelSelectionMode,
  AgentSource,
  normalizeAgentAvatarIcon,
  normalizeSubagentCollaborationMode,
  SubagentCollaborationMode,
} from '../shared/agent';
import { AgentAccessErrorCode } from '../shared/agent/constants';
import { usesManagedPresetAvatar } from '../shared/agent/presetAvatar';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS,
  COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES,
  COWORK_SEARCH_MESSAGE_PAGE_MAX_SIZE,
  COWORK_SEARCH_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  CoworkForkMode,
  type CoworkForkMode as CoworkForkModeType,
  CoworkSessionSource,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../shared/cowork/constants';
import type { CoworkErrorDetail } from '../shared/cowork/errorDetail';
import {
  type CoworkGoal,
  CoworkGoalActivation,
  normalizeCoworkGoal,
  stripCoworkGoalActivation,
} from '../shared/cowork/goal';
import {
  type CoworkLlmTrace,
  type CoworkTurnUsage,
  type CoworkTurnUsageAnchor,
  getCoworkTurnUsage,
  isValidLlmTraceId,
  reconcileStaleTurnUsage,
} from '../shared/cowork/llmTurnUsage';
import { mergeCoworkMessageMetadata } from '../shared/cowork/messageMetadata';
import type { CoworkModelChange } from '../shared/cowork/modelChange';
import { OpenClawCronRunMetadataKey } from '../shared/cowork/openclawCronSessionKey';
import {
  COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
  type CoworkMessageRailIndexItem,
  getCoworkRailPreview,
} from '../shared/cowork/rail';
import type {
  CoworkSearchMessage,
  CoworkSearchMessageCursor,
  CoworkSearchMessagePage,
  CoworkSessionContentMatch,
} from '../shared/cowork/search';
import { buildSearchSnippet } from '../shared/cowork/searchSnippet';
import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
} from '../shared/cowork/selectedText';
import {
  COWORK_SESSION_FILTER_DEFAULT_LIMIT,
  COWORK_SESSION_FILTER_MAX_IDS,
  COWORK_SESSION_FILTER_MAX_LIMIT,
  type CoworkSessionFilterQuery,
} from '../shared/cowork/sessionFilter';
import {
  type DshPermissionPreset,
  parseDshPermissionPreset,
} from '../shared/dshEngine/hostConstants';
import { workbenchOfficeFormat } from '../shared/dshEngine/workbench';
import { workbenchDocumentLinks } from '../shared/dshEngine/workbenchDocuments';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../shared/kit/constants';
import { type ModelPresetId, parseModelPresetId, parseModelPresetModelId } from '../shared/modelPresets/constants';
import {
  type Platform,
  PlatformRegistry,
} from '../shared/platform';
import {
  type ModelThinkingLevel,
  parseModelThinkingLevel,
} from '../shared/providers/modelThinking';
import { RemoteHistoryRestore, type RemoteOwner } from '../shared/remote/constants';
import { RemoteTelemetryEvent } from '../shared/remote/telemetry';
import { AgentAccessError, AgentOwnerStore, scopedSessionVisibilitySql } from './agentOwnership';
import { t } from './i18n';
import {
  buildCoworkContinuityCapsule,
  ContinuityCapsuleSource,
  type CoworkContinuityCapsule,
} from './libs/agentEngine/coworkContinuityCapsule';
import { VISIBLE_COWORK_SESSION_SQL as VISIBLE_SUBAGENT_SESSION_SQL } from './libs/agentEngine/subagent/sessionVisibility';
import { buildIncreasedForkTitle } from './libs/coworkForkTitle';
import { deriveForkToolUseId } from './libs/coworkForkToolUseIds';
import { CoworkMessageEditStore } from './libs/coworkMessageEditStore';
import { CoworkMessageVersionStore } from './libs/coworkMessageVersionStore';
import { readTranscriptPageRows } from './libs/dsh/dshTranscriptPageRows';
import type { ExternalUsageTicket } from './libs/dsh/externalTurnUsage';
import { LocalDshSessionDeletions } from './libs/dsh/localDshSessionDeletions';
import { compactMessageMetadataMedia } from './libs/mediaMetadataCompaction';
import {
  type SessionProjection,
  type SessionProjectionChanges,
  SessionProjectionNotifications,
} from './libs/sessionProjectionNotifications';
import { parseStoredMessageMetadata } from './libs/storedMessageMetadata';
import { ownershipOperationGate } from './ownershipOperationGate';
import { withAutomationLocalEviction } from './remote/automationHistoryLedger';
import { automationSessionOptions, scheduledAutomationSourceId } from './remote/automationOwnership';
import { sameOwner } from './remote/canonical';
import { DesktopDeliveryTool, observeDesktopTool } from './remote/desktopDeliveryEvidence';
import { retryLegacyAutomationOwnership } from './remote/legacyAutomationOwnership';
import { isCloudSyncExcludedOwnershipSource } from './remote/remoteCloudSyncPolicy';
import { deleteDeliveryReceiptsForSessions } from './remote/remoteDeliveryLedger';
import { recordRemoteSessionDeletion } from './remote/remoteLocalGc';
import type { AutomationSessionFilter } from './remote/remotePublicationOrigins';
import { RemoteStore } from './remote/remoteStore';
import { remoteDiagnosticLog } from './remote/remoteSyncLog';
import { captureRemoteTelemetry } from './remote/remoteTelemetry';
import { foldScheduledSessions, UNFOLDED_SCHEDULED_SESSION_SQL } from './scheduledTask/foldScheduledSessions';
import { ScheduledConversationBusy } from './scheduledTask/scheduledConversationBusy';
import { deleteSubagentHistoryForSessions } from './subagentHistoryCleanup';

const VISIBLE_COWORK_SESSION_SQL = `${VISIBLE_SUBAGENT_SESSION_SQL} AND ${UNFOLDED_SCHEDULED_SESSION_SQL}`;


/**
 * Media details may still carry generated images as inline data URLs; they are copied into
 * several rows and re-read on every page load, so stored metadata keeps file references only.
 */
const serializeMessageMetadata = (metadata: CoworkMessageMetadata | null | undefined): string | null =>
  metadata ? JSON.stringify(compactMessageMetadataMedia(metadata)) : null;

// Default working directory for new users
const getDefaultWorkingDirectory = (): string => {
  return path.join(os.homedir(), 'lobsterai', 'project');
};

const TASK_WORKSPACE_CONTAINER_DIR = '.lobsterai-tasks';

const normalizeRecentWorkspacePath = (cwd: string): string => {
  const resolved = path.resolve(cwd);
  const marker = `${path.sep}${TASK_WORKSPACE_CONTAINER_DIR}${path.sep}`;
  const markerIndex = resolved.lastIndexOf(marker);
  if (markerIndex > 0) {
    return resolved.slice(0, markerIndex);
  }
  return resolved;
};

const DEFAULT_MEMORY_ENABLED = true;
const DEFAULT_MEMORY_IMPLICIT_UPDATE_ENABLED = true;
const DEFAULT_MEMORY_LLM_JUDGE_ENABLED = false;
export type CoworkMemoryGuardLevel = 'strict' | 'standard' | 'relaxed';
const DEFAULT_MEMORY_GUARD_LEVEL: CoworkMemoryGuardLevel = 'strict';
const DEFAULT_MEMORY_USER_MEMORIES_MAX_ITEMS = 12;
const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;
const MEMORY_NEAR_DUPLICATE_MIN_SCORE = 0.82;
const MEMORY_PROCEDURAL_TEXT_RE =
  /(执行以下命令|run\s+(?:the\s+)?following\s+command|\b(?:cd|npm|pnpm|yarn|node|python|bash|sh|git|curl|wget)\b|\$[A-Z_][A-Z0-9_]*|&&|--[a-z0-9-]+|\/tmp\/|\.sh\b|\.bat\b|\.ps1\b)/i;
const MEMORY_ASSISTANT_STYLE_TEXT_RE = /^(?:使用|use)\s+[A-Za-z0-9._-]+\s*(?:技能|skill)/i;

const DEFAULT_EMBEDDING_ENABLED = false;
const DEFAULT_EMBEDDING_PROVIDER = 'openai';
const DEFAULT_EMBEDDING_MODEL = '';
const DEFAULT_EMBEDDING_LOCAL_MODEL_PATH = '';
const DEFAULT_EMBEDDING_VECTOR_WEIGHT = 0.7;
const DEFAULT_EMBEDDING_REMOTE_BASE_URL = '';
const DEFAULT_EMBEDDING_REMOTE_API_KEY = '';

const DEFAULT_DREAMING_ENABLED = false;
const DEFAULT_DREAMING_FREQUENCY = '0 3 * * *';
const DEFAULT_DREAMING_MODEL = '';
const DEFAULT_DREAMING_TIMEZONE = '';

// Regexes and helper inlined from the removed coworkMemoryExtractor module.
// Used only by shouldAutoDeleteMemoryText() during startup memory cleanup.
const CHINESE_QUESTION_PREFIX_RE = /^(?:请问|问下|问一下|是否|能否|可否|为什么|为何|怎么|如何|谁|什么|哪(?:里|儿|个)?|几|多少|要不要|会不会|是不是|能不能|可不可以|行不行|对不对|好不好)/u;
const ENGLISH_QUESTION_PREFIX_RE = /^(?:what|who|why|how|when|where|which|is|are|am|do|does|did|can|could|would|will|should)\b/i;
const QUESTION_INLINE_RE = /(是不是|能不能|可不可以|要不要|会不会|有没有|对不对|好不好)/i;
const QUESTION_SUFFIX_RE = /(吗|么|呢|嘛)\s*$/u;

function isQuestionLikeMemoryText(text: string): boolean {
  // This function has its own normalization (strips trailing punctuation)
  // that differs from normalizeMemoryText, so it cannot reuse that helper.
  const normalized = text.replace(/\s+/g, ' ').trim().replace(/[。！!]+$/g, '').trim();
  if (!normalized) return false;
  if (/[？?]\s*$/.test(normalized)) return true;
  if (CHINESE_QUESTION_PREFIX_RE.test(normalized)) return true;
  if (ENGLISH_QUESTION_PREFIX_RE.test(normalized)) return true;
  if (QUESTION_INLINE_RE.test(normalized)) return true;
  if (QUESTION_SUFFIX_RE.test(normalized)) return true;
  return false;
}

function normalizeMemoryGuardLevel(value: string | undefined): CoworkMemoryGuardLevel {
  if (value === 'strict' || value === 'standard' || value === 'relaxed') return value;
  return DEFAULT_MEMORY_GUARD_LEVEL;
}

function parseBooleanConfig(value: string | undefined, fallback: boolean): boolean {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on')
    return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off')
    return false;
  return fallback;
}

function parseExecutionMode(value: string | undefined): CoworkExecutionMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'auto' || normalized === 'sandbox' || normalized === 'local') return normalized;
  return 'local';
}

function clampMemoryUserMemoriesMaxItems(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MEMORY_USER_MEMORIES_MAX_ITEMS;
  return Math.max(
    MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
    Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(value)),
  );
}

function parseEmbeddingVectorWeight(value: string | undefined): number {
  if (!value) return DEFAULT_EMBEDDING_VECTOR_WEIGHT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_EMBEDDING_VECTOR_WEIGHT;
  return Math.max(0, Math.min(1, parsed));
}

function normalizeMemoryText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeStringIdList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function normalizeAgentThinkingLevel(
  value: ModelThinkingLevel | '' | undefined,
): ModelThinkingLevel | '' {
  if (!value) return '';
  const parsed = parseModelThinkingLevel(value);
  if (!parsed) {
    throw new Error(`Invalid agent thinking level: ${String(value)}`);
  }
  return parsed;
}

function parseStringIdList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    return normalizeStringIdList(JSON.parse(value) as string[]);
  } catch {
    return [];
  }
}

function extractConversationSearchTerms(value: string): string[] {
  const normalized = normalizeMemoryText(value).toLowerCase();
  if (!normalized) return [];

  const terms: string[] = [];
  const seen = new Set<string>();
  const addTerm = (term: string): void => {
    const normalizedTerm = normalizeMemoryText(term).toLowerCase();
    if (!normalizedTerm) return;
    if (/^[a-z0-9]$/i.test(normalizedTerm)) return;
    if (seen.has(normalizedTerm)) return;
    seen.add(normalizedTerm);
    terms.push(normalizedTerm);
  };

  // Keep the full phrase and additionally match by per-token terms.
  addTerm(normalized);
  const tokens = normalized
    .split(/[\s,，、|/\\;；]+/g)
    .map(token => token.replace(/^['"`]+|['"`]+$/g, '').trim())
    .filter(Boolean);

  for (const token of tokens) {
    addTerm(token);
    if (terms.length >= 8) break;
  }

  return terms.slice(0, 8);
}

function normalizeMemoryMatchKey(value: string): string {
  return normalizeMemoryText(value)
    .toLowerCase()
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMemorySemanticKey(value: string): string {
  const key = normalizeMemoryMatchKey(value);
  if (!key) return '';
  return key
    .replace(/^(?:the user|user|i am|i m|i|my|me)\s+/i, '')
    .replace(/^(?:该用户|这个用户|用户|本人|我的|我们|咱们|咱|我|你的|你)\s*/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTokenFrequencyMap(value: string): Map<string, number> {
  const tokens = value
    .split(/\s+/g)
    .map(token => token.trim())
    .filter(Boolean);
  const map = new Map<string, number>();
  for (const token of tokens) {
    map.set(token, (map.get(token) || 0) + 1);
  }
  return map;
}

function scoreTokenOverlap(left: string, right: string): number {
  const leftMap = buildTokenFrequencyMap(left);
  const rightMap = buildTokenFrequencyMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [token, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(token) || 0);
  }

  const denominator = Math.min(leftCount, rightCount);
  if (denominator <= 0) return 0;
  return intersection / denominator;
}

function buildCharacterBigramMap(value: string): Map<string, number> {
  const compact = value.replace(/\s+/g, '').trim();
  if (!compact) return new Map<string, number>();
  if (compact.length <= 1) return new Map<string, number>([[compact, 1]]);

  const map = new Map<string, number>();
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2);
    map.set(gram, (map.get(gram) || 0) + 1);
  }
  return map;
}

function scoreCharacterBigramDice(left: string, right: string): number {
  const leftMap = buildCharacterBigramMap(left);
  const rightMap = buildCharacterBigramMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [gram, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(gram) || 0);
  }

  const denominator = leftCount + rightCount;
  if (denominator <= 0) return 0;
  return (2 * intersection) / denominator;
}

function scoreMemorySimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;

  const compactLeft = left.replace(/\s+/g, '');
  const compactRight = right.replace(/\s+/g, '');
  if (compactLeft && compactLeft === compactRight) {
    return 1;
  }

  let phraseScore = 0;
  if (
    compactLeft &&
    compactRight &&
    (compactLeft.includes(compactRight) || compactRight.includes(compactLeft))
  ) {
    phraseScore =
      Math.min(compactLeft.length, compactRight.length) /
      Math.max(compactLeft.length, compactRight.length);
  }

  return Math.max(
    phraseScore,
    scoreTokenOverlap(left, right),
    scoreCharacterBigramDice(left, right),
  );
}

function scoreMemoryTextQuality(value: string): number {
  const normalized = normalizeMemoryText(value);
  if (!normalized) return 0;
  let score = normalized.length;
  if (/^(?:该用户|这个用户|用户)\s*/u.test(normalized)) {
    score -= 12;
  }
  if (/^(?:the user|user)\b/i.test(normalized)) {
    score -= 12;
  }
  if (/^(?:我|我的|我是|我有|我会|我喜欢|我偏好)/u.test(normalized)) {
    score += 4;
  }
  if (/^(?:i|i am|i'm|my)\b/i.test(normalized)) {
    score += 4;
  }
  return score;
}

function choosePreferredMemoryText(currentText: string, incomingText: string): string {
  const normalizedCurrent = truncate(normalizeMemoryText(currentText), 360);
  const normalizedIncoming = truncate(normalizeMemoryText(incomingText), 360);
  if (!normalizedCurrent) return normalizedIncoming;
  if (!normalizedIncoming) return normalizedCurrent;

  const currentScore = scoreMemoryTextQuality(normalizedCurrent);
  const incomingScore = scoreMemoryTextQuality(normalizedIncoming);
  if (incomingScore > currentScore + 1) return normalizedIncoming;
  if (currentScore > incomingScore + 1) return normalizedCurrent;
  return normalizedIncoming.length >= normalizedCurrent.length
    ? normalizedIncoming
    : normalizedCurrent;
}

function buildMemoryFingerprint(text: string): string {
  const key = normalizeMemoryMatchKey(text);
  return crypto.createHash('sha1').update(key).digest('hex');
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars - 1)}…`;
}

function parseTimeToMs(input?: string | null): number | null {
  if (!input) return null;
  const timestamp = Date.parse(input);
  if (!Number.isFinite(timestamp)) return null;
  return timestamp;
}

function normalizeMessageTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function shouldAutoDeleteMemoryText(text: string): boolean {
  const normalized = normalizeMemoryText(text);
  if (!normalized) return false;
  return (
    MEMORY_ASSISTANT_STYLE_TEXT_RE.test(normalized) ||
    MEMORY_PROCEDURAL_TEXT_RE.test(normalized) ||
    isQuestionLikeMemoryText(normalized)
  );
}

// Types mirroring src/types/cowork.ts for main process use
export type { CoworkSessionStatus } from '../shared/cowork/constants';
export type CoworkMessageType = 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
export type CoworkExecutionMode = 'auto' | 'local' | 'sandbox';
export type CoworkAgentEngine = 'dsh';

export type { AgentSource } from '../shared/agent';

export interface Agent {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  identity: string;
  model: string;
  modelSelectionMode?: AgentModelSelectionMode;
  thinkingLevel: ModelThinkingLevel | '';
  workingDirectory: string;
  icon: string;
  iconCustomized?: boolean;
  skillIds: string[];
  subagentCollaborationMode: SubagentCollaborationMode;
  subagentAllowAgentIds: string[];
  enabled: boolean;
  pinned: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
  isDefault: boolean;
  source: AgentSource;
  presetId: string;
  presetRevision?: number;
  dismissedPresetRevision?: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateAgentRequest {
  id?: string;
  name: string;
  description?: string;
  systemPrompt?: string;
  identity?: string;
  model?: string;
  modelSelectionMode?: AgentModelSelectionMode;
  thinkingLevel?: ModelThinkingLevel | '';
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentCollaborationMode?: SubagentCollaborationMode;
  subagentAllowAgentIds?: string[];
  source?: AgentSource;
  presetId?: string;
  presetRevision?: number;
}

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  systemPrompt?: string;
  identity?: string;
  model?: string;
  modelSelectionMode?: AgentModelSelectionMode;
  thinkingLevel?: ModelThinkingLevel | '';
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentCollaborationMode?: SubagentCollaborationMode;
  subagentAllowAgentIds?: string[];
  enabled?: boolean;
  pinned?: boolean;
  sortOrder?: number | null;
}


/** Live +N/-M line counts streamed while a file tool call's arguments are generated. */
export interface CoworkLiveEditDiff {
  added: number;
  removed: number;
}

export interface CoworkMessageMetadata {
  dshDelivery?: import('../shared/dshEngine/hostConstants').DshDeliveryOutcome | null;
  submissionOwner?: string;
  /** The native dsh log that owns this assistant event's sequence number. */
  dshSessionId?: string;
  seq?: number;
  imageAttachments?: import('../shared/cowork/imageAttachments').CoworkImageAttachmentPayload[];
  imageAttachmentPreviews?: import('../shared/cowork/imageAttachments').CoworkImageAttachmentPreview[];
  dshAttachments?: import('../shared/attachments/types').DshPersistedAttachmentRef[];
  historyImageReferences?: { name: string; path: string; previewOnly: boolean }[];
  browserAnnotations?: import('../shared/cowork/browserAnnotations').CoworkBrowserAnnotationMessageBatch[];
  turnOutcome?: import('../shared/cowork/turnOutcome').CoworkTurnOutcome;
  imageEdits?: import('../shared/imageEditing/types').ImageEditMessageSnapshot[];
  messageVersion?: import('../shared/cowork/messageEdit').CoworkMessageVersionInfo;
  modelChange?: CoworkModelChange;
  modelPresetId?: ModelPresetId;
  resolvedModelId?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: string;
  toolUseId?: string | null;
  error?: string;
  errorDetail?: CoworkErrorDetail;
  isError?: boolean;
  isStreaming?: boolean;
  isFinal?: boolean;
  /** True while the model is still streaming this tool call's arguments. */
  isGenerating?: boolean;
  liveEditDiff?: CoworkLiveEditDiff;
  skillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  contextPercent?: number;
  model?: string;
  agentName?: string;
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  localMediaAttachments?: Array<{
    localPath: string;
    mimeType?: string;
    name?: string;
  }>;
  /** User messages: trace carried by every model request of the turn. */
  llmTrace?: CoworkLlmTrace & {
    /** Local origin ownership survives history reconciliation and process reload. */
    usageContext?: { sessionId: string; ownerAccountKey: string; serverBaseUrl: string };
  };
  /** User messages: credits and tokens the turn consumed on LobsterAI models. */
  turnUsage?: CoworkTurnUsage;
  /** Last closed external attempt and recoverable ledger work for this prompt. */
  externalUsageAttempt?: string;
  externalUsagePending?: ExternalUsageTicket;
  /** Server media task IDs created by this turn; prices are read from the server. */
  turnMediaTaskIds?: string[];
  [key: string]: unknown;
}

export interface CoworkMessage {
  id: string;
  type: CoworkMessageType;
  content: string;
  timestamp: number;
  metadata?: CoworkMessageMetadata;
}

export interface CoworkConversationReplacementEntry {
  role: 'user' | 'assistant';
  text: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
}

export interface CoworkMessageReplacementEntry {
  type: CoworkMessageType;
  content: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
}

export interface CoworkSession {
  id: string;
  title: string;
  claudeSessionId: string | null;
  scheduledTaskId: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  modelPresetId?: ModelPresetId | null;
  contextWindowOverride?: number | null;
  contextWindowOwnerKey?: string | null;
  thinkingLevel?: ModelThinkingLevel | '';
  executionMode: CoworkExecutionMode;
  permissionPreset?: DshPermissionPreset | null;
  dshAgentPreset?: string | null;
  activeSkillIds: string[];
  agentId: string;
  imPlatform?: Platform | null;
  /** IM and scheduled sessions have no interactive question UI. */
  userQuestionsDisabled?: boolean;
  messages: CoworkMessage[];
  /** Offset of the first loaded message in the full message history. */
  messagesOffset: number;
  /** Total number of messages stored for this session. */
  totalMessages: number;
  /**
   * Start of the turn the first loaded message belongs to, when that turn
   * began before `messagesOffset`. Filled in for the renderer only.
   */
  leadingTurnStartTimestamp?: number | null;
  leadingTurnUsage?: CoworkTurnUsageAnchor | null;
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  parentSessionAgentId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkModeType;
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  goal?: CoworkGoal | null;
  source?: CoworkSessionSource | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertSubagentChildSessionOptions {
  id: string;
  parentSessionId: string;
  childSessionKey: string;
  agentId: string;
  title: string;
  task?: string | null;
  status?: CoworkSessionStatus;
  createdAt?: number;
}

export interface CoworkSessionSummary {
  id: string;
  title: string;
  scheduledTaskId: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd?: string;
  agentId: string;
  imPlatform?: Platform | null;
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkModeType;
  forkGitBranch?: string | null;
  goal?: CoworkGoal | null;
  source?: CoworkSessionSource | null;
  readOnlyHistory?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type CoworkUserMemoryStatus = 'created' | 'stale' | 'deleted';

export interface CoworkUserMemory {
  id: string;
  text: string;
  confidence: number;
  isExplicit: boolean;
  status: CoworkUserMemoryStatus;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

export interface CoworkUserMemorySource {
  id: string;
  memoryId: string;
  sessionId: string | null;
  messageId: string | null;
  role: 'user' | 'assistant' | 'tool' | 'system';
  isActive: boolean;
  createdAt: number;
}

export interface CoworkUserMemorySourceInput {
  sessionId?: string;
  messageId?: string;
  role?: 'user' | 'assistant' | 'tool' | 'system';
}

export interface CoworkUserMemoryStats {
  total: number;
  created: number;
  stale: number;
  deleted: number;
  explicit: number;
  implicit: number;
}

export interface CoworkConversationSearchRecord {
  sessionId: string;
  title: string;
  updatedAt: number;
  url: string;
  human: string;
  assistant: string;
}

export interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: CoworkExecutionMode;
  agentEngine: CoworkAgentEngine;
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: CoworkMemoryGuardLevel;
  memoryUserMemoriesMaxItems: number;
  skipMissedJobs: boolean;
  openClawHeartbeatEnabled: boolean;
  openClawSkillReviewEnabled: boolean;
  openClawMemoryFlushEnabled: boolean;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingLocalModelPath: string;
  embeddingVectorWeight: number;
  embeddingRemoteBaseUrl: string;
  embeddingRemoteApiKey: string;
  dreamingEnabled: boolean;
  dreamingFrequency: string;
  dreamingModel: string;
  dreamingTimezone: string;
}

export type CoworkConfigUpdate = Partial<Pick<
CoworkConfig,
  | 'workingDirectory'
  | 'executionMode'
  | 'agentEngine'
  | 'memoryEnabled'
  | 'memoryImplicitUpdateEnabled'
  | 'memoryLlmJudgeEnabled'
  | 'memoryGuardLevel'
  | 'memoryUserMemoriesMaxItems'
  | 'skipMissedJobs'
  | 'openClawHeartbeatEnabled'
  | 'openClawSkillReviewEnabled'
  | 'openClawMemoryFlushEnabled'
  | 'embeddingEnabled'
  | 'embeddingProvider'
  | 'embeddingModel'
  | 'embeddingLocalModelPath'
  | 'embeddingVectorWeight'
  | 'embeddingRemoteBaseUrl'
  | 'embeddingRemoteApiKey'
  | 'dreamingEnabled'
  | 'dreamingFrequency'
  | 'dreamingModel'
  | 'dreamingTimezone'
>>;

export type PluginSource = 'npm' | 'clawhub' | 'git' | 'local' | 'openclaw';

export interface UserInstalledPlugin {
  pluginId: string;
  source: PluginSource;
  spec: string;
  registry?: string;
  version?: string;
  enabled: boolean;
  installedAt: number;
  config?: Record<string, unknown>;
}


let cachedDefaultSystemPrompt: { path: string; mtimeMs: number; content: string } | null = null;

const getDefaultSystemPrompt = (): string => {
  try {
    const promptPath = path.join(app.getAppPath(), 'resources', 'SYSTEM_PROMPT.md');
    const mtimeMs = fs.statSync(promptPath).mtimeMs;
    if (
      cachedDefaultSystemPrompt !== null
      && cachedDefaultSystemPrompt.path === promptPath
      && cachedDefaultSystemPrompt.mtimeMs === mtimeMs
    ) {
      return cachedDefaultSystemPrompt.content;
    }
    const content = fs.readFileSync(promptPath, 'utf-8');
    cachedDefaultSystemPrompt = { path: promptPath, mtimeMs, content };
    return content;
  } catch {
    return cachedDefaultSystemPrompt?.content ?? '';
  }
};

interface CoworkMessageRow {
  id: string;
  type: string;
  content: string;
  metadata: string | null;
  created_at: number;
  sequence: number | null;
}

interface CoworkContinuityCapsuleRow {
  session_id: string;
  version: number;
  revision: number;
  capsule_json: string;
  updated_at: number;
  last_source: string;
  last_compacted_at: number | null;
}

export interface CoworkForkSessionOptions {
  sourceSessionId: string;
  forkMode?: CoworkForkModeType;
  forkedFromMessageId?: string | null;
  title?: string;
  cwdOverride?: string;
  workspacePath?: string | null;
  gitBranch?: string | null;
  gitBaseRef?: string | null;
  contextMessages?: CoworkForkContextMessage[];
}

export interface CoworkForkContextMessage {
  content: string;
  metadata: CoworkMessageMetadata;
}

interface CoworkForkBoundary {
  sequence: number | null;
  createdAt: number;
}

interface CoworkUserMemoryRow {
  id: string;
  text: string;
  fingerprint: string;
  confidence: number;
  is_explicit: number;
  status: string;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
}

interface CoworkSessionSummaryRow {
  id: string;
  title: string;
  scheduled_task_id: string | null;
  status: string;
  pinned: number | null;
  pin_order: number | null;
  cwd?: string | null;
  agent_id: string | null;
  im_platform?: string | null;
  source?: string | null;
  parent_session_id?: string | null;
  parent_session_title?: string | null;
  forked_at?: number | null;
  fork_mode?: string | null;
  fork_git_branch?: string | null;
  goal_json?: string | null;
  is_read_only_history?: number | null;
  created_at: number;
  updated_at: number;
}

interface CoworkSessionSearchOptions {
  query: string;
  agentSidebar?: boolean;
  limit?: number;
  offset?: number;
  agentId?: string;
}

interface CoworkSessionContentSearchOptions {
  query: string;
  limit?: number;
  agentId?: string;
}

export interface CoworkSessionContentSearchResult {
  session: CoworkSessionSummary;
  match: CoworkSessionContentMatch;
}

const COWORK_SESSION_CONTENT_SEARCH_LIMIT = 50;

export interface CreateCoworkSessionOptions {
  /** Initial sidebar activity time when importing a historical session. */
  updatedAt?: number;
  /** Only explicit authenticated creation/bound automation may provide an owner. */
  owner?: RemoteOwner | null;
  /** Whether a newly owned session should opt into cloud sync immediately. */
  syncEnabled?: boolean;
  ownershipSource?: string;
  publicationSourceId?: string;
  id?: string;
  scheduledTaskId?: string | null;
  thinkingLevel?: ModelThinkingLevel | '';
  permissionPreset?: DshPermissionPreset | null;
  dshAgentPreset?: string | null;
  source?: CoworkSessionSource | null;
}

export class CoworkStore {
  private db: Database.Database;
  private sessionExistsStmt?: Database.Statement;
  private claudeSessionIdStmt?: Database.Statement;
  private visibleSidebarSessionStmt?: Database.Statement;
  private readonly dshDeletions: LocalDshSessionDeletions;
  readonly remote: RemoteStore;
  readonly agentOwnership: AgentOwnerStore;
  remoteCreationOwner: () => RemoteOwner | null = () => null;
  remoteCloudSyncEnabled: (owner: RemoteOwner | null) => boolean = () => true;
  readonly messageEdits: CoworkMessageEditStore;
  readonly messageVersions: CoworkMessageVersionStore;
  private readonly sessionProjectionNotifications: SessionProjectionNotifications;
  private readonly knownIMPlatforms = new Set<string>(PlatformRegistry.platforms);
  private coworkSessionColumnsCache: Set<string> | null = null;

  constructor(db: Database.Database, options: { deferRemoteSynchronization?: boolean } = {}) {
    this.db = db;
    this.dshDeletions = new LocalDshSessionDeletions(db);
    this.remote = new RemoteStore(db, {
      deferredProjection: true, deferSynchronization: true,
      canReadAnonymousSession: (id, actor) => this.canReadSession(id, actor),
    });
    this.agentOwnership = new AgentOwnerStore(db);
    if (!options.deferRemoteSynchronization) {
      try { this.remote.initializeSynchronization(); }
      catch (error) { console.warn('[CoworkStore] Optional remote synchronization unavailable', error); }
    }
    this.sessionProjectionNotifications = new SessionProjectionNotifications({
      runTransaction: operation => this.remote.transaction(operation),
      isInTransaction: () => this.db.inTransaction,
      readProjection: sessionId => this.getOne<SessionProjection>(
        `SELECT title, agent_id AS agentId,
          created_at AS createdAt, updated_at AS updatedAt
         FROM cowork_sessions WHERE id = ?`,
        [sessionId],
      ),
    });
    this.ensurePermissionPresetColumn();
    this.ensureContinuityCapsuleTable();
    this.runSessionTransaction(() => {
      foldScheduledSessions(db);
      retryLegacyAutomationOwnership(this.remote);
    });
    this.messageEdits = new CoworkMessageEditStore(db, (sessionId, operation) => this.writeSessionProjections([sessionId], operation));
    this.messageVersions = new CoworkMessageVersionStore(db, (sessionId, operation) => this.writeSessionProjections([sessionId], operation));
  }

  private ensurePermissionPresetColumn(): void {
    try {
      const table = this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cowork_sessions'")
        .get();
      if (!table) return;
      const columns = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
      if (!columns.some((col) => col.name.toLowerCase() === 'permission_preset')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT;');
      }
      if (!columns.some((col) => col.name.toLowerCase() === 'dsh_agent_preset')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN dsh_agent_preset TEXT;');
      }
    } catch {
      // Ignore if database is read-only or schema already migrated.
    }
  }

  onSessionProjectionChanges(listener: (changes: SessionProjectionChanges) => void): () => void {
    return this.sessionProjectionNotifications.subscribe(listener);
  }

  /** All outer transactions containing session writes must use this boundary. */
  runSessionTransaction<T>(operation: () => T): T {
    return this.sessionProjectionNotifications.transaction(operation);
  }

  private writeSessionProjections<T>(sessionIds: readonly string[], operation: () => T): T {
    return this.runSessionTransaction(() => {
      this.sessionProjectionNotifications.capture(sessionIds);
      return operation();
    });
  }

  private ensureContinuityCapsuleTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_session_capsules (
        session_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        capsule_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        last_source TEXT NOT NULL,
        last_compacted_at INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);
  }

  private getOne<T>(sql: string, params: (string | number | null)[] = []): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private getAll<T>(sql: string, params: (string | number | null)[] = []): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, (match) => `\\${match}`);
  }

  private hasIMSessionMappingsTable(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS exists_flag FROM sqlite_master WHERE type = 'table' AND name = 'im_session_mappings'")
      .get() as { exists_flag?: number } | undefined;
    return !!row;
  }

  private hasCoworkSessionColumn(columnName: string): boolean {
    if (!this.coworkSessionColumnsCache) {
      try {
        const columns = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
        this.coworkSessionColumnsCache = new Set(columns.map((col) => col.name.toLowerCase()));
      } catch {
        this.coworkSessionColumnsCache = new Set();
      }
    }
    return this.coworkSessionColumnsCache.has(columnName.toLowerCase());
  }

  private getSessionSummaryColumns(sessionAlias = 's'): string {
    const imPlatformColumn = this.hasIMSessionMappingsTable()
      ? `(
          SELECT m.platform
          FROM im_session_mappings m
          WHERE m.cowork_session_id = ${sessionAlias}.id
          ORDER BY m.last_active_at DESC
          LIMIT 1
        ) AS im_platform`
      : 'NULL AS im_platform';
    const parentSessionTitleColumn = this.hasCoworkSessionColumn('parent_session_id')
      ? `(
          SELECT p.title
          FROM cowork_sessions p
          WHERE p.id = ${sessionAlias}.parent_session_id
          LIMIT 1
        ) AS parent_session_title`
      : 'NULL AS parent_session_title';
    const forkGitBranchColumn = this.hasCoworkSessionColumn('fork_git_branch')
      ? `${sessionAlias}.fork_git_branch`
      : 'NULL AS fork_git_branch';
    const sourceColumn = this.hasCoworkSessionColumn('source')
      ? `${sessionAlias}.source`
      : 'NULL AS source';
    const readOnlyHistoryColumn = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cowork_session_ownership'")
      .get()
      ? `(
          SELECT CASE WHEN o.ownership_status = '${RemoteHistoryRestore.ReadOnly}' THEN 1 ELSE 0 END
          FROM cowork_session_ownership o
          WHERE o.session_id = ${sessionAlias}.id
          LIMIT 1
        ) AS is_read_only_history`
      : '0 AS is_read_only_history';

    return `${sessionAlias}.id, ${sessionAlias}.title, ${sessionAlias}.scheduled_task_id,
      ${sessionAlias}.status, ${sessionAlias}.pinned, ${sessionAlias}.pin_order,
      ${sessionAlias}.cwd, ${sessionAlias}.agent_id, ${imPlatformColumn}, ${sourceColumn},
      ${sessionAlias}.parent_session_id, ${parentSessionTitleColumn}, ${sessionAlias}.forked_at, ${sessionAlias}.fork_mode,
      ${forkGitBranchColumn}, ${sessionAlias}.goal_json, ${readOnlyHistoryColumn},
      ${sessionAlias}.created_at, ${sessionAlias}.updated_at`;
  }

  private normalizeSessionSource(value: string | null | undefined): CoworkSessionSource | null {
    const trimmed = value?.trim();
    if (!trimmed) return null;
    const allowed = Object.values(CoworkSessionSource) as string[];
    return allowed.includes(trimmed) ? (trimmed as CoworkSessionSource) : null;
  }

  private normalizeIMPlatform(value: string | null | undefined): Platform | null {
    const platform = value?.trim().split(':', 1)[0];
    if (!platform) return null;
    if (this.knownIMPlatforms.has(platform)) return platform as Platform;
    return PlatformRegistry.platformOfChannel(platform) ?? null;
  }

  private parseGoalJson(value: string | null | undefined): CoworkGoal | null {
    if (!value) return null;
    try {
      const normalized = normalizeCoworkGoal(JSON.parse(value));
      return normalized ? { ...normalized, activation: CoworkGoalActivation.Disarmed } : null;
    } catch (error) {
      console.warn('[CoworkStore] Failed to parse goal_json:', error);
      return null;
    }
  }

  private serializeGoal(goal: CoworkGoal | null | undefined): string | null {
    return goal ? JSON.stringify(stripCoworkGoalActivation(goal)) : null;
  }

  private mapSessionSummaryRow(row: CoworkSessionSummaryRow): CoworkSessionSummary {
    return {
      id: row.id,
      title: row.title,
      scheduledTaskId: row.scheduled_task_id?.trim() || null,
      status: row.status as CoworkSessionStatus,
      pinned: Boolean(row.pinned),
      pinOrder: row.pin_order ?? null,
      cwd: row.cwd?.trim() || '',
      agentId: row.agent_id || 'main',
      imPlatform: this.normalizeIMPlatform(row.im_platform),
      source: this.normalizeSessionSource(row.source),
      parentSessionId: row.parent_session_id ?? null,
      parentSessionTitle: row.parent_session_title?.trim() || null,
      forkedAt: row.forked_at ?? null,
      forkMode: (row.fork_mode as CoworkForkModeType | undefined) ?? CoworkForkMode.None,
      forkGitBranch: row.fork_git_branch?.trim() || null,
      goal: this.parseGoalJson(row.goal_json),
      ...(row.is_read_only_history ? { readOnlyHistory: true } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private upsertConfig(key: string, value: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO cowork_config (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(key, value, now);
  }

  createSession(
    title: string,
    cwd: string,
    systemPrompt: string = '',
    executionMode: CoworkExecutionMode = 'local',
    activeSkillIds: string[] = [],
    agentId: string = 'main',
    modelOverride: string = '',
    options: CreateCoworkSessionOptions = {},
  ): CoworkSession {
    const id = options.id || uuidv4();
    const now = Date.now();
    const updatedAt = normalizeMessageTimestamp(options.updatedAt) ?? now;
    const scheduledTaskId = options.scheduledTaskId?.trim() || null;
    const thinkingLevel = options.thinkingLevel ?? '';
    const permissionPreset = parseDshPermissionPreset(options.permissionPreset);
    const dshAgentPreset = typeof options.dshAgentPreset === 'string' && options.dshAgentPreset.trim()
      ? options.dshAgentPreset.trim()
      : null;
    const source = this.normalizeSessionSource(options.source ?? null);

    this.writeSessionProjections([id], () => {
      this.db
        .prepare(
          `
        INSERT INTO cowork_sessions (id, title, claude_session_id, scheduled_task_id, status, cwd, system_prompt, model_override, thinking_level, execution_mode, permission_preset, active_skill_ids, agent_id, pinned, created_at, updated_at)
        VALUES (?, ?, NULL, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `,
        )
        .run(
          id,
          title,
          scheduledTaskId,
          cwd,
          systemPrompt,
          modelOverride,
          thinkingLevel,
          executionMode,
          permissionPreset,
          JSON.stringify(activeSkillIds),
          agentId,
          now,
          updatedAt,
        );
      if (source && this.hasCoworkSessionColumn('source')) {
        this.db.prepare('UPDATE cowork_sessions SET source = ? WHERE id = ?').run(source, id);
      }
      if (dshAgentPreset && this.hasCoworkSessionColumn('dsh_agent_preset')) {
        this.db.prepare('UPDATE cowork_sessions SET dsh_agent_preset = ? WHERE id = ?').run(dshAgentPreset, id);
      }
      const owner = options.owner ?? null;
      const excludedFromCloudSync = Boolean(scheduledTaskId)
        || isCloudSyncExcludedOwnershipSource(options.ownershipSource);
      const syncEnabled = excludedFromCloudSync
        ? false
        : (options.syncEnabled ?? (owner ? this.remoteCloudSyncEnabled(owner) : false));
      this.remote.assignNew(id, owner, options.ownershipSource || 'local_create', undefined, options.publicationSourceId, syncEnabled);
    });

    return {
      id,
      title,
      claudeSessionId: null,
      scheduledTaskId,
      status: 'idle',
      pinned: false,
      pinOrder: null,
      cwd,
      systemPrompt,
      modelOverride,
      thinkingLevel,
      executionMode,
      permissionPreset,
      dshAgentPreset,
      activeSkillIds,
      agentId,
      imPlatform: null,
      source,
      userQuestionsDisabled: Boolean(scheduledTaskId),
      messages: [],
      messagesOffset: 0,
      totalMessages: 0,
      parentSessionId: null,
      parentSessionTitle: null,
      parentSessionAgentId: null,
      forkedFromMessageId: null,
      forkedAt: null,
      forkMode: CoworkForkMode.None,
      forkWorkspacePath: null,
      forkGitBranch: null,
      forkGitBaseRef: null,
      createdAt: now,
      updatedAt,
    };
  }

  /** Only the creator may retain a failed admission before any input or run exists. */
  recordLocalStartFailure(
    sessionId: string,
    owner: RemoteOwner | null,
    input: { content: string; metadata?: CoworkMessageMetadata; timestamp: number },
    assertCurrent: () => void,
  ): CoworkSession | null {
    return this.runSessionTransaction(() => {
      assertCurrent();
      const session = this.getSession(sessionId, 0);
      if (!session || session.status !== 'idle' || session.claudeSessionId
        || this.countSessionMessages(sessionId) > 0 || this.remote.run(sessionId)
        || this.remote.messageRunBinding(sessionId)) return null;
      this.remote.assertActor(sessionId, owner);
      const actualOwner = this.remote.owner(sessionId);
      if (owner === null ? actualOwner !== null : !sameOwner(owner, actualOwner)) {
        throw new Error('Session owner changed');
      }
      this.remote.assertNoDeletionEffect(sessionId);
      this.addMessage(sessionId, { type: 'user', content: input.content, metadata: input.metadata }, input.timestamp);
      this.addMessage(sessionId, { type: 'system', content: t('coworkSessionAdmissionFailed') });
      this.updateSession(sessionId, { status: 'error' });
      return this.getSession(sessionId);
    });
  }

  /** Existence check for polling loops; getSession also loads a page of messages. */
  sessionExists(id: string): boolean {
    this.sessionExistsStmt ??= this.db.prepare('SELECT 1 AS found FROM cowork_sessions WHERE id = ?');
    return this.sessionExistsStmt.get(id) !== undefined;
  }

  getSession(id: string, messageLimit = COWORK_MESSAGE_PAGE_SIZE): CoworkSession | null {
    interface SessionRow {
      id: string;
      title: string;
      claude_session_id: string | null;
      scheduled_task_id: string | null;
      status: string;
      pinned?: number | null;
      pin_order?: number | null;
      cwd: string;
      system_prompt: string;
      model_override?: string | null;
      model_preset_id?: string | null;
      context_window_override?: number | null;
      context_window_owner_key?: string | null;
      thinking_level?: string | null;
      execution_mode?: string | null;
      permission_preset?: string | null;
      dsh_agent_preset?: string | null;
      active_skill_ids?: string | null;
      agent_id?: string | null;
      im_platform?: string | null;
      source?: string | null;
      goal_json?: string | null;
      created_at: number;
      updated_at: number;
    }

    const imPlatformColumn = this.hasIMSessionMappingsTable()
      ? `(
          SELECT m.platform
          FROM im_session_mappings m
          WHERE m.cowork_session_id = cowork_sessions.id
          ORDER BY m.last_active_at DESC
          LIMIT 1
        ) AS im_platform`
      : 'NULL AS im_platform';
    const sourceColumn = this.hasCoworkSessionColumn('source')
      ? 'source'
      : 'NULL AS source';
    const dshAgentPresetColumn = this.hasCoworkSessionColumn('dsh_agent_preset')
      ? 'dsh_agent_preset'
      : 'NULL AS dsh_agent_preset';

    const row = this.getOne<SessionRow>(
      `
      SELECT id, title, claude_session_id, scheduled_task_id, status, pinned, pin_order, cwd, system_prompt, model_override, model_preset_id, context_window_override, context_window_owner_key, thinking_level, execution_mode, permission_preset, ${dshAgentPresetColumn}, active_skill_ids, agent_id, ${imPlatformColumn}, ${sourceColumn}, goal_json, created_at, updated_at
      FROM cowork_sessions
      WHERE id = ?
    `,
      [id],
    );

    if (!row) return null;

    const totalMessages = this.countSessionMessages(id);
    const messageOffset = Math.max(0, totalMessages - messageLimit);
    const messages =
      messageOffset > 0
        ? this.getPagedSessionMessages(id, messageLimit, messageOffset)
        : this.getSessionMessages(id);
    // Model changes also reload this page; keep usage and timing when its user
    // message is outside the window. Metadata-only reads need no turn context.
    const leadingTurn = messageOffset > 0 && messages.length > 0
      ? this.getTurnContextAt(id, messageOffset)
      : null;

    let activeSkillIds: string[] = [];
    if (row.active_skill_ids) {
      try {
        activeSkillIds = JSON.parse(row.active_skill_ids);
      } catch (e) {
        console.error('[CoworkStore] Failed to parse active_skill_ids for session', id, e);
        activeSkillIds = [];
      }
    }

    return {
      id: row.id,
      title: row.title,
      claudeSessionId: row.claude_session_id,
      scheduledTaskId: row.scheduled_task_id?.trim() || null,
      status: row.status as CoworkSessionStatus,
      pinned: Boolean(row.pinned),
      pinOrder: row.pin_order ?? null,
      cwd: row.cwd,
      systemPrompt: row.system_prompt,
      modelOverride: row.model_override || '',
      modelPresetId: parseModelPresetId(row.model_preset_id),
      contextWindowOverride: row.context_window_override ?? null,
      contextWindowOwnerKey: row.context_window_owner_key ?? null,
      thinkingLevel: parseModelThinkingLevel(row.thinking_level) ?? '',
      executionMode: (row.execution_mode as CoworkExecutionMode) || 'local',
      permissionPreset: parseDshPermissionPreset(row.permission_preset),
      dshAgentPreset: row.dsh_agent_preset?.trim() || null,
      activeSkillIds,
      agentId: row.agent_id || 'main',
      imPlatform: this.normalizeIMPlatform(row.im_platform),
      source: this.normalizeSessionSource(row.source),
      // Use the stored mapping, including instance-qualified names such as "feishu:bot-2".
      userQuestionsDisabled: Boolean(row.scheduled_task_id?.trim() || row.im_platform),
      messages,
      messagesOffset: messageOffset,
      totalMessages,
      leadingTurnStartTimestamp: leadingTurn?.startTimestamp ?? null,
      leadingTurnUsage: leadingTurn?.usageAnchor ?? null,
      ...this.getSessionForkMetadata(row.id),
      goal: this.parseGoalJson(row.goal_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getContinuityCapsule(sessionId: string): CoworkContinuityCapsule | null {
    const row = this.getOne<CoworkContinuityCapsuleRow>(
      `
      SELECT session_id, version, revision, capsule_json, updated_at, last_source, last_compacted_at
      FROM cowork_session_capsules
      WHERE session_id = ?
    `,
      [sessionId],
    );
    if (!row) return null;
    try {
      const capsule = JSON.parse(row.capsule_json) as CoworkContinuityCapsule;
      return {
        ...capsule,
        sessionId: row.session_id,
        version: 1,
        revision: row.revision,
        updatedAt: row.updated_at,
        lastSource: row.last_source as CoworkContinuityCapsule['lastSource'],
        completedFacts: Array.isArray(capsule.completedFacts) ? capsule.completedFacts : [],
        ...(row.last_compacted_at != null ? { lastCompactedAt: row.last_compacted_at } : {}),
      };
    } catch (error) {
      console.warn(`[CoworkStore] corrupt continuity capsule detected for session ${sessionId}, ignoring capsule.`, error);
      return null;
    }
  }

  upsertContinuityCapsule(sessionId: string, capsule: CoworkContinuityCapsule): void {
    this.db
      .prepare(
        `
      INSERT INTO cowork_session_capsules (
        session_id, version, revision, capsule_json, updated_at, last_source, last_compacted_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        version = excluded.version,
        revision = excluded.revision,
        capsule_json = excluded.capsule_json,
        updated_at = excluded.updated_at,
        last_source = excluded.last_source,
        last_compacted_at = excluded.last_compacted_at
    `,
      )
      .run(
        sessionId,
        capsule.version,
        capsule.revision,
        JSON.stringify(capsule),
        capsule.updatedAt,
        capsule.lastSource,
        capsule.lastCompactedAt ?? null,
      );
  }

  deleteContinuityCapsules(sessionIds: string[]): void {
    const uniqueIds = Array.from(new Set(sessionIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    const placeholders = uniqueIds.map(() => '?').join(',');
    this.db.prepare(`DELETE FROM cowork_session_capsules WHERE session_id IN (${placeholders})`).run(...uniqueIds);
  }

  private copyContinuityCapsuleToFork(sourceSessionId: string, forkedSessionId: string, timestamp: number): void {
    const source = this.getContinuityCapsule(sourceSessionId);
    if (!source) return;
    const copied: CoworkContinuityCapsule = {
      ...source,
      sessionId: forkedSessionId,
      revision: 1,
      updatedAt: timestamp,
      lastSource: ContinuityCapsuleSource.Fork,
    };
    this.upsertContinuityCapsule(forkedSessionId, copied);
  }

  private getSessionForkMetadata(id: string): Pick<
    CoworkSession,
    | 'parentSessionId'
    | 'parentSessionTitle'
    | 'parentSessionAgentId'
    | 'forkedFromMessageId'
    | 'forkedAt'
    | 'forkMode'
    | 'forkWorkspacePath'
    | 'forkGitBranch'
    | 'forkGitBaseRef'
  > {
    try {
      const row = this.db
        .prepare(
          `
          SELECT s.parent_session_id, s.forked_from_message_id, s.forked_at, s.fork_mode,
                 s.fork_workspace_path, s.fork_git_branch, s.fork_git_base_ref,
                 p.title AS parent_session_title,
                 p.agent_id AS parent_session_agent_id
          FROM cowork_sessions s
          LEFT JOIN cowork_sessions p ON p.id = s.parent_session_id
          WHERE s.id = ?
        `,
        )
        .get(id) as
        | {
            parent_session_id?: string | null;
            parent_session_title?: string | null;
            parent_session_agent_id?: string | null;
            forked_from_message_id?: string | null;
            forked_at?: number | null;
            fork_mode?: string | null;
            fork_workspace_path?: string | null;
            fork_git_branch?: string | null;
            fork_git_base_ref?: string | null;
          }
        | undefined;

      return {
        parentSessionId: row?.parent_session_id ?? null,
        parentSessionTitle: row?.parent_session_title?.trim() || null,
        parentSessionAgentId: row?.parent_session_agent_id?.trim() || null,
        forkedFromMessageId: row?.forked_from_message_id ?? null,
        forkedAt: row?.forked_at ?? null,
        forkMode: (row?.fork_mode as CoworkForkModeType | undefined) ?? CoworkForkMode.None,
        forkWorkspacePath: row?.fork_workspace_path ?? null,
        forkGitBranch: row?.fork_git_branch ?? null,
        forkGitBaseRef: row?.fork_git_base_ref ?? null,
      };
    } catch {
      return {
        parentSessionId: null,
        parentSessionTitle: null,
        parentSessionAgentId: null,
        forkedFromMessageId: null,
        forkedAt: null,
        forkMode: CoworkForkMode.None,
        forkWorkspacePath: null,
        forkGitBranch: null,
        forkGitBaseRef: null,
      };
    }
  }

  private getTakenSessionTitles(): Set<string> {
    const rows = this.getAll<{ title?: string | null }>('SELECT title FROM cowork_sessions');
    const titles = new Set<string>();
    for (const row of rows) {
      const trimmed = row.title?.trim();
      if (trimmed) titles.add(trimmed);
    }
    return titles;
  }

  forkSession(options: CoworkForkSessionOptions): CoworkSession {
    const source = this.getSession(options.sourceSessionId, 0);
    if (!source) {
      throw new Error(`Session ${options.sourceSessionId} not found`);
    }
    if (source.status === 'running') {
      throw new Error('Cannot fork a running session.');
    }

    const forkMode = options.forkMode ?? CoworkForkMode.Conversation;
    const id = uuidv4();
    const now = Date.now();
    const title = options.title?.trim() || buildIncreasedForkTitle(source.title, this.getTakenSessionTitles());
    const cwd = options.cwdOverride ?? source.cwd;
    const forkedFromMessageId = options.forkedFromMessageId?.trim() || null;
    const forkBoundary = forkedFromMessageId
      ? this.getMessageForkBoundary(options.sourceSessionId, forkedFromMessageId)
      : null;
    const messageLimitSequence = forkBoundary?.sequence ?? null;

    if (forkedFromMessageId && (!forkBoundary || forkBoundary.sequence == null)) {
      throw new Error(`Message ${forkedFromMessageId} not found in session ${options.sourceSessionId}`);
    }

    const sourceMessages = this.getForkSourceMessages(
      options.sourceSessionId,
      messageLimitSequence,
      forkedFromMessageId,
    );
    const forkedMessageIds = new Map(sourceMessages.map(row => [row.id, uuidv4()]));
    const contextMessages = this.getForkContextMessages(
      options.sourceSessionId,
      options.contextMessages ?? [],
      forkBoundary,
    );
    const insertSession = this.db.prepare(
      `
      INSERT INTO cowork_sessions (
        id, title, claude_session_id, status, cwd, system_prompt, model_override, thinking_level,
        execution_mode, active_skill_ids, agent_id, pinned, pin_order,
        parent_session_id, forked_from_message_id, forked_at, fork_mode,
        fork_workspace_path, fork_git_branch, fork_git_base_ref,
        created_at, updated_at
      )
      VALUES (?, ?, NULL, 'idle', ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    );
    const insertMessage = this.db.prepare(
      `
      INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    );

    this.writeSessionProjections([id], () => {
      const parentOwner = this.remote.owner(options.sourceSessionId);
      const syncEnabled = parentOwner ? this.remoteCloudSyncEnabled(parentOwner) : false;
      this.remote.inheritNew(id, options.sourceSessionId, syncEnabled);
      insertSession.run(
        id,
        title,
        cwd,
        source.systemPrompt,
        source.modelOverride,
        source.thinkingLevel ?? '',
        source.executionMode,
        JSON.stringify(source.activeSkillIds),
        source.agentId,
        source.id,
        forkedFromMessageId,
        now,
        forkMode,
        options.workspacePath ?? null,
        options.gitBranch ?? null,
        options.gitBaseRef ?? null,
        now,
        now,
      );

      this.db.prepare('UPDATE cowork_sessions SET model_preset_id = ?, context_window_override = ?, context_window_owner_key = ?, permission_preset = ? WHERE id = ?')
        .run(source.modelPresetId ?? null, source.contextWindowOverride ?? null, source.contextWindowOwnerKey ?? null, source.permissionPreset ?? null, id);

      for (const contextMessage of contextMessages) {
        const content = contextMessage.content.trim();
        if (!content) continue;
        insertMessage.run(
          uuidv4(),
          id,
          'system',
          content,
          JSON.stringify({
            hidden: true,
            ...contextMessage.metadata,
            kind: contextMessage.metadata.kind ?? CoworkSystemMessageKind.ForkCompactionSummary,
          }),
          now,
          null,
        );
      }

      for (const row of sourceMessages) {
        insertMessage.run(
          forkedMessageIds.get(row.id) ?? uuidv4(),
          id,
          row.type,
          row.content,
          this.sanitizeForkMessageMetadata(row.type, row.metadata, forkedMessageIds, id),
          row.created_at,
          row.sequence,
        );
      }

      if (forkedFromMessageId) {
        // The parent's latest capsule can describe turns beyond the selected message.
        this.upsertContinuityCapsule(id, buildCoworkContinuityCapsule({
          sessionId: id,
          messages: sourceMessages.map(row => this.parseStoredMessage(options.sourceSessionId, row)),
          source: ContinuityCapsuleSource.Fork,
          sourceMessageId: forkedMessageIds.get(forkedFromMessageId),
          now,
        }));
      } else {
        this.copyContinuityCapsuleToFork(options.sourceSessionId, id, now);
      }
    });

    const forked = this.getSession(id);
    if (!forked) {
      throw new Error(`Forked session ${id} could not be loaded`);
    }
    return forked;
  }

  private getMessageForkBoundary(sessionId: string, messageId: string): CoworkForkBoundary | null {
    const row = this.db
      .prepare('SELECT sequence, created_at FROM cowork_messages WHERE session_id = ? AND id = ?')
      .get(sessionId, messageId) as { sequence?: number | null; created_at?: number } | undefined;
    if (!row || typeof row.created_at !== 'number') return null;
    return {
      sequence: row.sequence ?? null,
      createdAt: row.created_at,
    };
  }

  getMessageTimestamp(sessionId: string, messageId: string): number | null {
    return this.getMessageForkBoundary(sessionId, messageId)?.createdAt ?? null;
  }

  hasDocumentMention(sessionId: string, file: string): boolean {
    // Legacy Office path buttons can originate from plain text. Other
    // preview types must be actual link destinations, never substrings.
    if (workbenchOfficeFormat(file)) {
      const direct = this.getOne<{ id: string }>(`
        SELECT id FROM cowork_messages
        WHERE session_id = ? AND type IN ('assistant', 'user') AND (instr(content, ?) OR instr(content, ?))
        LIMIT 1
      `, [sessionId, file, encodeURI(file)]);
      if (direct) return true;
    }

    // A stored link can escape just the spaces while Chromium also escapes
    // the non-ASCII filename. Compare decoded destinations, not basenames.
    const rows = this.db.prepare<[string], { content: string }>(`
      SELECT content FROM cowork_messages
      WHERE session_id = ? AND type IN ('assistant', 'user') AND instr(content, '](')
      ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC
    `).iterate(sessionId);
    for (const { content } of rows) {
      if (workbenchDocumentLinks(content).some(link => link.path === file)) return true;
    }
    return false;
  }

  getMessage(sessionId: string, messageId: string): CoworkMessage | null {
    const row = this.getOne<CoworkMessageRow>(
      'SELECT id, type, content, metadata, created_at, sequence FROM cowork_messages WHERE session_id = ? AND id = ?',
      [sessionId, messageId],
    );
    return row ? this.parseStoredMessage(sessionId, row) : null;
  }

  getUserMessageByRequestId(sessionId: string, requestId: string): CoworkMessage | null {
    const row = this.getOne<CoworkMessageRow>(`
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type = 'user'
        AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.requestId') END = ?
      LIMIT 1
    `, [sessionId, requestId]);
    return row ? this.parseStoredMessage(sessionId, row) : null;
  }

  getLatestUserMessage(sessionId: string): CoworkMessage | null {
    const row = this.getOne<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type = 'user'
      ORDER BY
        COALESCE(sequence, created_at) DESC,
        created_at DESC,
        ROWID DESC
      LIMIT 1
    `,
      [sessionId],
    );
    return row ? this.parseStoredMessage(sessionId, row) : null;
  }

  /** Exact primary trace only. Fork copies and ambiguous legacy matches are not owners. */
  findUserMessageByTrace(traceId: string, sessionId?: string): { sessionId: string; message: CoworkMessage } | null {
    if (!isValidLlmTraceId(traceId)) return null;
    const rows = this.getAll<CoworkMessageRow & { session_id: string }>(`
      SELECT id, session_id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE type = 'user' ${sessionId ? 'AND session_id = ?' : ''}
        AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.llmTrace.traceId') END = ?
        AND COALESCE(CASE WHEN json_valid(metadata)
          THEN json_extract(metadata, '$.llmTrace.usageContext.sessionId') END, session_id) = session_id
      LIMIT 2
    `, sessionId ? [sessionId, traceId] : [traceId]);
    if (rows.length !== 1) return null;
    return { sessionId: rows[0].session_id, message: this.parseStoredMessage(rows[0].session_id, rows[0]) };
  }

  private parseStoredMessage(sessionId: string, row: CoworkMessageRow): CoworkMessage {
    const metadata = parseStoredMessageMetadata(row.metadata, () => {
      console.warn(
        `[CoworkStore] corrupt metadata detected for message ${row.id} in session ${sessionId}, discarding metadata`,
      );
    });
    return {
      id: row.id,
      type: row.type as CoworkMessageType,
      content: row.content,
      timestamp: row.created_at,
      metadata,
    };
  }

  private shouldCopyForkContextMessage(
    message: CoworkForkContextMessage,
    forkBoundary: CoworkForkBoundary | null,
  ): boolean {
    if (!forkBoundary) return true;
    const checkpointCreatedAt = message.metadata.checkpointCreatedAt;
    return typeof checkpointCreatedAt === 'number' && checkpointCreatedAt <= forkBoundary.createdAt;
  }

  private getForkContextMessages(
    sourceSessionId: string,
    providedMessages: CoworkForkContextMessage[],
    forkBoundary: CoworkForkBoundary | null,
  ): CoworkForkContextMessage[] {
    const provided = providedMessages.find((message) => (
      message.content.trim() && this.shouldCopyForkContextMessage(message, forkBoundary)
    ));
    if (provided) return [provided];

    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type = 'system'
      ORDER BY created_at DESC, ROWID DESC
    `,
      [sourceSessionId],
    );

    for (const row of rows) {
      if (!row.metadata || !row.content.trim()) continue;
      try {
        const metadata = JSON.parse(row.metadata) as CoworkMessageMetadata;
        if (metadata.kind !== CoworkSystemMessageKind.ForkCompactionSummary) continue;
        const inherited = { content: row.content, metadata };
        if (this.shouldCopyForkContextMessage(inherited, forkBoundary)) {
          return [inherited];
        }
      } catch {
        // Ignore malformed hidden context metadata and continue copying visible history.
      }
    }
    return [];
  }

  private getForkSourceMessages(
    sessionId: string,
    maxSequence: number | null,
    forkedFromMessageId: string | null,
  ): CoworkMessageRow[] {
    const where = maxSequence == null ? '' : 'AND sequence <= ?';
    const params: (string | number)[] = maxSequence == null ? [sessionId] : [sessionId, maxSequence];
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? ${where}
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
    `,
      params,
    );

    return rows.filter((row) => this.shouldCopyForkMessage(row, forkedFromMessageId));
  }

  private shouldCopyForkMessage(row: CoworkMessageRow, forkedFromMessageId: string | null): boolean {
    if (!row.metadata) return true;
    try {
      const metadata = JSON.parse(row.metadata) as CoworkMessageMetadata;
      if (metadata.kind === CoworkSystemMessageKind.ForkCompactionSummary) {
        return false;
      }
      if (row.id === forkedFromMessageId && row.content.trim()) {
        if (row.type === 'assistant' && metadata.isStreaming === true) {
          console.warn(
            `[CoworkFork] preserving selected assistant message ${row.id} despite stale streaming metadata.`,
          );
        }
        return true;
      }
      return row.type !== 'assistant' || metadata.isStreaming !== true;
    } catch {
      return true;
    }
  }

  private sanitizeForkMessageMetadata(
    messageType: string,
    metadataJson: string | null,
    forkedMessageIds: Map<string, string>,
    forkSessionId: string,
  ): string | null {
    if (!metadataJson) return null;
    try {
      const metadata = JSON.parse(metadataJson) as CoworkMessageMetadata;
      const sanitized: CoworkMessageMetadata = { ...metadata };
      const wasStreamingAssistant = messageType === 'assistant' && sanitized.isStreaming === true;
      delete sanitized.isStreaming;
      if (wasStreamingAssistant) sanitized.isFinal = true;
      // Results pair with their calls by this id, so it is remapped rather than dropped.
      if (typeof sanitized.toolUseId === 'string' && sanitized.toolUseId.trim()) {
        sanitized.toolUseId = deriveForkToolUseId(forkSessionId, sanitized.toolUseId);
      } else {
        delete sanitized.toolUseId;
      }
      if (typeof sanitized.toolCallId === 'string' && sanitized.toolCallId.trim()) {
        sanitized.toolCallId = deriveForkToolUseId(forkSessionId, sanitized.toolCallId);
      } else {
        delete sanitized.toolCallId;
      }
      delete sanitized.mediaStatusDetails;
      delete sanitized.pendingApproval;
      delete sanitized.requestId;
      delete sanitized.runId;
      delete sanitized.remoteRunId;
      if (messageType === 'user' && metadata.remoteCommandId) sanitized.isForkedRemoteUserMessage = true;
      delete sanitized.remoteCommandId;
      delete sanitized.turnToken;
      delete sanitized.openClawRunId;
      delete sanitized.openClawSessionKey;
      // Versions belong to the source session's gateway transcript.
      delete sanitized.messageVersion;
      delete sanitized[OpenClawCronRunMetadataKey.SessionKey];
      delete sanitized[OpenClawCronRunMetadataKey.EntryIndex];
      if (Array.isArray(sanitized.selectedTextSnippets)) {
        sanitized.selectedTextSnippets = sanitized.selectedTextSnippets.map(snippet => ({
          ...snippet,
          ...(snippet.sourceMessageId && (snippet.sourceType ?? snippet.sourceMessageType) === CoworkSelectedTextSource.AssistantMessage
            ? {
              sourceMessageId: forkedMessageIds.get(snippet.sourceMessageId) ?? snippet.sourceMessageId,
              sourceId: forkedMessageIds.get(snippet.sourceMessageId) ?? snippet.sourceId,
            }
            : {}),
        }));
      }
      return Object.keys(sanitized).length > 0 ? serializeMessageMetadata(sanitized) : null;
    } catch {
      return null;
    }
  }

  updateSession(
    id: string,
    updates: Partial<
      Pick<
        CoworkSession,
        'title' | 'claudeSessionId' | 'status' | 'cwd' | 'systemPrompt' | 'modelOverride' | 'modelPresetId' | 'contextWindowOverride' | 'contextWindowOwnerKey' | 'thinkingLevel' | 'executionMode' | 'permissionPreset' | 'goal'
      >
    >,
    options: { touchUpdatedAt?: boolean } = {},
  ): void {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];

    // updated_at drives session list ordering, so by default it only moves on
    // a real status transition (run start/finish). Runtime adapters re-assert
    // 'running' on every stream event; those no-op writes must not reorder.
    // Callers can still force or suppress the touch via options.
    let touchUpdatedAt = options.touchUpdatedAt;
    if (touchUpdatedAt === undefined && updates.status !== undefined) {
      const current = this.db
        .prepare('SELECT status FROM cowork_sessions WHERE id = ?')
        .get(id) as { status: string } | undefined;
      touchUpdatedAt = !current || current.status !== updates.status;
    }
    if (touchUpdatedAt) {
      setClauses.push('updated_at = ?');
      values.push(Date.now());
    }

    if (updates.title !== undefined) {
      setClauses.push('title = ?');
      values.push(updates.title);
    }
    if (updates.claudeSessionId !== undefined) {
      setClauses.push('claude_session_id = ?');
      values.push(updates.claudeSessionId);
    }
    if (updates.status !== undefined) {
      setClauses.push('status = ?');
      values.push(updates.status);
    }
    if (updates.cwd !== undefined) {
      setClauses.push('cwd = ?');
      values.push(updates.cwd);
    }
    if (updates.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(updates.systemPrompt);
    }
    if (updates.modelOverride !== undefined) {
      setClauses.push('model_override = ?');
      values.push(updates.modelOverride);
    }
    if (updates.modelPresetId !== undefined) {
      setClauses.push('model_preset_id = ?');
      values.push(updates.modelPresetId);
    }
    if (updates.thinkingLevel !== undefined) {
      setClauses.push('thinking_level = ?');
      values.push(updates.thinkingLevel);
    }
    if (updates.contextWindowOverride !== undefined) {
      setClauses.push('context_window_override = ?');
      values.push(updates.contextWindowOverride);
    }
    if (updates.contextWindowOwnerKey !== undefined) {
      setClauses.push('context_window_owner_key = ?');
      values.push(updates.contextWindowOwnerKey);
    }
    if (updates.executionMode !== undefined) {
      setClauses.push('execution_mode = ?');
      values.push(updates.executionMode);
    }
    if (updates.permissionPreset !== undefined) {
      setClauses.push('permission_preset = ?');
      values.push(updates.permissionPreset === null ? null : parseDshPermissionPreset(updates.permissionPreset));
    }
    if (updates.goal !== undefined) {
      setClauses.push('goal_json = ?');
      values.push(this.serializeGoal(updates.goal));
    }

    if (setClauses.length === 0) return;

    values.push(id);
    this.writeSessionProjections([id], () => {
      this.db
        .prepare(
          `
        UPDATE cowork_sessions
        SET ${setClauses.join(', ')}
        WHERE id = ?
      `,
        )
        .run(...values);
      if (updates.permissionPreset !== undefined) this.remote.permissionChanged(id);
    });
  }

  listSessionIdsByAgent(agentId: string, actor?: RemoteOwner | null): string[] {
    const access = scopedSessionVisibilitySql(this.db, actor);
    const rows = this.getAll<{ id: string }>(
      `SELECT s.id FROM cowork_sessions s WHERE s.agent_id = ? AND ${access.sql}`,
      [agentId, ...access.parameters],
    );
    return rows.map(row => row.id);
  }

  /** IM sessions pinned to their own model, with the OpenClaw session that stores the pin. */
  listChannelSessionModelOverrides(): Array<{ sessionId: string; modelOverride: string; sessionKey: string }> {
    if (!this.hasIMSessionMappingsTable()) return [];
    const rows = this.getAll<{ id: string; model_override: string; openclaw_session_key: string }>(
      `
      SELECT s.id, s.model_override, MAX(m.openclaw_session_key) AS openclaw_session_key
      FROM cowork_sessions s
      JOIN im_session_mappings m ON m.cowork_session_id = s.id
      WHERE s.model_override != '' AND COALESCE(m.openclaw_session_key, '') != ''
      GROUP BY s.id
    `,
    );
    return rows.map(row => ({
      sessionId: row.id,
      modelOverride: row.model_override,
      sessionKey: row.openclaw_session_key,
    }));
  }

  private deleteSessionRows(ids: string[], options?: { skipRemoteDeletion?: boolean }): string[] {
    if (ids.length === 0) return [];
    this.sessionProjectionNotifications.capture(ids);
    this.dshDeletions.record(ids);
    if (!options?.skipRemoteDeletion) {
      for (const id of ids) recordRemoteSessionDeletion(this.remote, id);
    }
    const placeholders = ids.map(() => '?').join(',');
    const affectedArtifactRows = this.getAll<{ artifact_id: string }>(
      `SELECT DISTINCT artifact_id
       FROM library_artifact_sessions
       WHERE session_id IN (${placeholders})`,
      ids,
    );
    this.db.prepare(`DELETE FROM library_artifact_sessions WHERE session_id IN (${placeholders})`).run(...ids);
    this.db.prepare(`DELETE FROM cowork_session_capsules WHERE session_id IN (${placeholders})`).run(...ids);
    // Foreign keys are not enforced on this connection, so edit and version records are removed by hand.
    for (const table of ['cowork_message_edits', 'cowork_message_versions', 'cowork_message_version_switches']) {
      this.db.prepare(`DELETE FROM ${table} WHERE session_id IN (${placeholders})`).run(...ids);
    }
    this.db.prepare(`DELETE FROM cowork_messages WHERE session_id IN (${placeholders})`).run(...ids);
    deleteSubagentHistoryForSessions(this.db, ids);
    const hasScheduledArchivesTable = Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cowork_scheduled_session_archives'").get(),
    );
    if (hasScheduledArchivesTable) {
      this.db.prepare(`DELETE FROM cowork_scheduled_session_archives WHERE session_id IN (${placeholders})`).run(...ids);
    }
    deleteDeliveryReceiptsForSessions(this.db, ids);
    this.db.prepare(`DELETE FROM cowork_sessions WHERE id IN (${placeholders})`).run(...ids);
    const affectedArtifactIds = affectedArtifactRows.map(row => row.artifact_id);
    this.sessionProjectionNotifications.recordDeletion(ids, affectedArtifactIds);
    return affectedArtifactIds;
  }

  private deleteSessionsForAgent(agentId: string): string[] {
    const sessionIds = this.listSessionIdsByAgent(agentId);
    for (const sessionId of sessionIds) {
      this.markMemorySourcesInactiveBySession(sessionId);
    }
    this.deleteSessionRows(sessionIds);
    return sessionIds;
  }

  suppressLegacyDshReimport(dshSessionId: string, messageIds: readonly string[], coworkSessionId: string | null): boolean {
    return this.runSessionTransaction(() => {
      if (!this.dshDeletions.hasDetachedJournalMessages(dshSessionId, messageIds, coworkSessionId)) return false;
      if (coworkSessionId && (
        this.remote.owner(coworkSessionId) || this.remote.run(coworkSessionId)
        || !this.dshDeletions.isUnmaterializedExternalSession(coworkSessionId, dshSessionId)
      )) return false;
      this.dshDeletions.retainJournal(dshSessionId, coworkSessionId);
      if (coworkSessionId) this.deleteSession(coworkSessionId);
      return true;
    });
  }

  deleteSession(id: string): string[] {
    const affectedArtifactIds = this.runSessionTransaction(() => {
      this.markMemorySourcesInactiveBySession(id);
      return this.deleteSessionRows([id]);
    });
    this.markOrphanImplicitMemoriesStale();
    return affectedArtifactIds;
  }

  deleteSessions(ids: string[]): string[] {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const affectedArtifactIds = this.runSessionTransaction(() => {
      for (const id of uniqueIds) {
        this.markMemorySourcesInactiveBySession(id);
      }
      return this.deleteSessionRows(uniqueIds);
    });
    this.markOrphanImplicitMemoriesStale();
    return affectedArtifactIds;
  }

  /**
   * Removes local session records for storage eviction without emitting remote
   * or automation-history deletion tombstones, and preserves extracted memories.
   */
  evictLocalSessions(ids: string[]): string[] {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return [];
    return this.runSessionTransaction(() =>
      withAutomationLocalEviction(this.db, () =>
        this.deleteSessionRows(uniqueIds, { skipRemoteDeletion: true }),
      ),
    );
  }

  /**
   * Returns unpinned, non-running top-level sessions (including folded archives)
   * bound to a scheduled task that have no child forks or subagent sessions.
   */
  listDeletableScheduledTaskSessionIds(taskId: string, actor?: RemoteOwner | null): string[] {
    const normalized = taskId.trim();
    if (!normalized) return [];
    const access = scopedSessionVisibilitySql(this.db, actor, 's', true);
    const rows = this.getAll<{ id: string }>(
      `SELECT s.id
       FROM cowork_sessions s
       WHERE s.scheduled_task_id = ?
         AND s.parent_session_id IS NULL
         AND s.pinned = 0
         AND s.status <> ?
         AND ${access.sql}
         AND NOT EXISTS (SELECT 1 FROM cowork_sessions c WHERE c.parent_session_id = s.id)`,
      [normalized, CoworkSessionStatusValue.Running, ...access.parameters],
    );
    return rows.map(row => row.id);
  }

  setSessionPinned(id: string, pinned: boolean): number | null {
    return this.remote.transaction(() => {
    if (!pinned) {
      this.db.prepare('UPDATE cowork_sessions SET pinned = 0, pin_order = NULL WHERE id = ?').run(id);
      return null;
    }

    const session = this.db
      .prepare('SELECT id FROM cowork_sessions WHERE id = ?')
      .get(id) as { id?: string } | undefined;
    if (!session) {
      return null;
    }

    const maxRow = this.db
      .prepare(
        `
        SELECT MAX(pin_order) as max_pin_order
        FROM cowork_sessions
        WHERE pinned = 1
      `,
      )
      .get() as { max_pin_order?: number | null } | undefined;
    // Use monotonic epoch-scale ordering across all agents so newly pinned sessions
    // always sort above earlier pins and legacy null pin_order rows.
    const pinOrder = Math.max(Date.now(), (maxRow?.max_pin_order ?? 0) + 1);
    this.db
      .prepare('UPDATE cowork_sessions SET pinned = 1, pin_order = ? WHERE id = ?')
      .run(pinOrder, id);
    return pinOrder;
    });
  }

  reorderPinnedSessions(sessionIds: string[], actor = this.remoteCreationOwner()): CoworkSessionSummary[] {
    const normalizedIds = Array.from(
      new Set(sessionIds.map((id) => id.trim()).filter(Boolean)),
    );
    const existingPinned = this.listFilteredSessions({
      pinnedOnly: true,
      limit: COWORK_SESSION_FILTER_MAX_LIMIT,
    }, actor);
    if (normalizedIds.length === 0 || existingPinned.length === 0) {
      return existingPinned;
    }

    const existingPinnedIdSet = new Set(existingPinned.map((session) => session.id));
    const orderedIds = normalizedIds.filter((id) => existingPinnedIdSet.has(id));
    if (orderedIds.length === 0) {
      return existingPinned;
    }

    const orderedIdSet = new Set(orderedIds);
    const finalIds = [
      ...orderedIds,
      ...existingPinned
        .map((session) => session.id)
        .filter((id) => !orderedIdSet.has(id)),
    ];

    const maxRow = this.db
      .prepare('SELECT MAX(pin_order) as max_pin_order FROM cowork_sessions WHERE pinned = 1')
      .get() as { max_pin_order?: number | null } | undefined;
    // Assign descending epoch-scale values so index 0 sorts first in DESC order
    // and any future newly pinned session naturally lands above the reordered list.
    const baseOrder = Math.max(Date.now(), (maxRow?.max_pin_order ?? 0) + finalIds.length);
    const updatePinOrder = this.db.prepare(
      'UPDATE cowork_sessions SET pin_order = ? WHERE id = ? AND pinned = 1',
    );
    this.runSessionTransaction(() => {
      finalIds.forEach((id, index) => {
        updatePinOrder.run(baseOrder - index, id);
      });
    });

    return this.listFilteredSessions({
      pinnedOnly: true,
      limit: COWORK_SESSION_FILTER_MAX_LIMIT,
    }, actor);
  }

  private sessionListFilter(agentId: string | undefined, actor: RemoteOwner | null | undefined, query?: string, agentSidebar = false): {
    sql: string; parameters: string[];
  } {
    const access = scopedSessionVisibilitySql(this.db, actor, 's', true);
    const clauses = [access.sql, VISIBLE_COWORK_SESSION_SQL];
    // Keep in sync with isAgentSidebarSessionVisible for live renderer updates.
    if (agentSidebar) {
      clauses.push(`(NULLIF(TRIM(s.scheduled_task_id), '') IS NULL OR NULLIF(TRIM(s.parent_session_id), '') IS NOT NULL
        OR s.pinned = 1)`);
    }
    const parameters = [...access.parameters];
    if (agentId) {
      clauses.push("COALESCE(NULLIF(TRIM(s.agent_id), ''), 'main') = ?");
      parameters.push(agentId);
    }
    if (query) {
      clauses.push("s.title LIKE ? ESCAPE '\\'");
      parameters.push(`%${this.escapeLikePattern(query)}%`);
    }
    return { sql: clauses.join(' AND '), parameters };
  }

  canReadSession(sessionId: string, actor: RemoteOwner | null): boolean {
    const filter = scopedSessionVisibilitySql(this.db, actor);
    return Boolean(this.db.prepare(`SELECT 1 FROM cowork_sessions s WHERE s.id=? AND (${filter.sql})`)
      .get(sessionId, ...filter.parameters));
  }

  getVisibleSidebarSession(id: string, actor: RemoteOwner | null): CoworkSessionSummary | null {
    const filter = this.sessionListFilter(undefined, actor, undefined, true);
    const sql = `
      SELECT ${this.getSessionSummaryColumns()} FROM cowork_sessions s
      WHERE s.id = ? AND ${filter.sql}
    `;
    // The visibility predicate can change on sign-in. Reuse only the statement, never its bindings or row.
    if (this.visibleSidebarSessionStmt?.source !== sql) {
      this.visibleSidebarSessionStmt = this.db.prepare(sql);
    }
    const row = this.visibleSidebarSessionStmt.get(id, ...filter.parameters) as CoworkSessionSummaryRow | undefined;
    return row ? this.mapSessionSummaryRow(row) : null;
  }

  listVisibleSessionPage(options: CoworkSessionSearchOptions, actor: RemoteOwner | null, pinnedFirst = true) {
    if (actor === undefined) throw new Error('Session access context is required');
    return this.db.transaction(() => ({
      sessions: this.searchSessions(options, actor, pinnedFirst),
      total: this.countSearchSessions(options, actor),
    }))();
  }

  countSessions(agentId?: string, actor?: RemoteOwner | null): number {
    const filter = this.sessionListFilter(agentId, actor);
    return (this.db.prepare(`SELECT COUNT(*) AS count FROM cowork_sessions s WHERE ${filter.sql}`)
      .get(...filter.parameters) as { count: number }).count;
  }

  listSessions(limit = COWORK_SESSION_PAGE_SIZE, offset = 0, agentId?: string, ownerOrOptions?: RemoteOwner | { pinnedFirst?: boolean } | null, actor?: RemoteOwner | null): CoworkSessionSummary[] {
    const options = ownerOrOptions && !('userId' in ownerOrOptions) ? ownerOrOptions : undefined;
    const owner = ownerOrOptions === null ? null : ownerOrOptions && 'userId' in ownerOrOptions ? ownerOrOptions : actor;
    return this.searchSessions({ query: '', limit, offset, agentId }, owner, options?.pinnedFirst);
  }

  countSearchSessions(options: CoworkSessionSearchOptions, actor?: RemoteOwner | null): number {
    const filter = this.sessionListFilter(options.agentId, actor, options.query.trim(), options.agentSidebar);
    return (this.db.prepare(`SELECT COUNT(*) AS count FROM cowork_sessions s WHERE ${filter.sql}`)
      .get(...filter.parameters) as { count: number }).count;
  }

  searchSessions(options: CoworkSessionSearchOptions, actor?: RemoteOwner | null, pinnedFirst = true): CoworkSessionSummary[] {
    const filter = this.sessionListFilter(options.agentId, actor, options.query.trim(), options.agentSidebar);
    const rows = this.getAll<CoworkSessionSummaryRow>(`
      SELECT ${this.getSessionSummaryColumns()} FROM cowork_sessions s
      WHERE ${filter.sql}
      ${pinnedFirst ? `ORDER BY s.pinned DESC,
        CASE WHEN s.pinned = 1 THEN COALESCE(s.pin_order, s.updated_at, s.created_at) END ASC,
        CASE WHEN s.pinned = 0 THEN s.updated_at END DESC,
        s.updated_at DESC` : 'ORDER BY s.updated_at DESC, s.created_at DESC'}
      LIMIT ? OFFSET ?
    `, [...filter.parameters, options.limit ?? COWORK_SESSION_PAGE_SIZE, options.offset ?? 0]);
    return rows.map(row => this.mapSessionSummaryRow(row));
  }

  /**
   * Find sessions whose user or non-thinking assistant messages contain the
   * query. Returns one entry per session, built from its most recent matching
   * message, ordered like the session list.
   */
  searchSessionContent(options: CoworkSessionContentSearchOptions, actor?: RemoteOwner | null): CoworkSessionContentSearchResult[] {
    const query = options.query.trim();
    if (!query) return [];
    const limit = options.limit ?? COWORK_SESSION_CONTENT_SEARCH_LIMIT;
    const pattern = `%${this.escapeLikePattern(query)}%`;
    const filter = this.sessionListFilter(options.agentId, actor);
    type ContentMatchRow = CoworkSessionSummaryRow & {
      match_message_id: string;
      match_message_type: 'user' | 'assistant';
      match_content: string;
      match_created_at: number;
      match_count: number;
    };
    // `msg` rather than `m`: the summary columns already use `m` for IM mappings.
    const rows = this.getAll<ContentMatchRow>(
      `
      WITH matched AS (
        SELECT
          msg.id,
          msg.session_id,
          msg.type,
          msg.created_at,
          ROW_NUMBER() OVER (
            PARTITION BY msg.session_id
            ORDER BY COALESCE(msg.sequence, msg.created_at) DESC, msg.created_at DESC, msg.ROWID DESC
          ) AS match_rank,
          COUNT(*) OVER (PARTITION BY msg.session_id) AS match_count
        FROM cowork_messages msg
        WHERE msg.type IN ('user', 'assistant')
          AND msg.content LIKE ? ESCAPE '\\'
          AND NOT (
            msg.type = 'assistant'
            AND msg.metadata IS NOT NULL
            AND json_valid(msg.metadata) = 1
            AND COALESCE(json_extract(msg.metadata, '$.isThinking'), 0) = 1
          )
      )
      SELECT ${this.getSessionSummaryColumns()},
        matched.id AS match_message_id,
        matched.type AS match_message_type,
        matched.created_at AS match_created_at,
        matched.match_count AS match_count,
        (SELECT content FROM cowork_messages WHERE id = matched.id) AS match_content
      FROM matched
      JOIN cowork_sessions s ON s.id = matched.session_id
      WHERE matched.match_rank = 1
        AND ${filter.sql}
      ORDER BY s.updated_at DESC
      LIMIT ?
    `,
      [pattern, ...filter.parameters, limit],
    );

    return rows.map(row => {
      const snippet = buildSearchSnippet(row.match_content ?? '', query);
      return {
        session: this.mapSessionSummaryRow(row),
        match: {
          sessionId: row.id,
          messageId: row.match_message_id,
          messageType: row.match_message_type,
          snippet: snippet.snippet,
          highlightStart: snippet.highlightStart,
          highlightLength: snippet.highlightLength,
          matchCount: row.match_count,
          matchedAt: row.match_created_at,
        },
      };
    });
  }

  /**
   * Sessions for the sidebar status/time filter, newest first. Reads the whole
   * table rather than the paged sidebar list so older matches are not missed.
   */
  listFilteredSessions(query: CoworkSessionFilterQuery, actor?: RemoteOwner | null): CoworkSessionSummary[] {
    const requestedLimit = query.limit ?? COWORK_SESSION_FILTER_DEFAULT_LIMIT;
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(COWORK_SESSION_FILTER_MAX_LIMIT, Math.floor(requestedLimit)))
      : COWORK_SESSION_FILTER_DEFAULT_LIMIT;
    const filter = this.sessionListFilter(undefined, actor, undefined, query.showScheduled === false);
    const conditions: string[] = [filter.sql];
    const params: (string | number)[] = [...filter.parameters];

    if (query.statuses) {
      const statuses = query.statuses.filter(status => typeof status === 'string' && status);
      if (statuses.length === 0) return [];
      conditions.push(`s.status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
    if (query.sessionIds) {
      const sessionIds = Array.from(new Set(
        query.sessionIds.filter(id => typeof id === 'string' && id),
      )).slice(0, COWORK_SESSION_FILTER_MAX_IDS);
      if (sessionIds.length === 0) return [];
      conditions.push(`s.id IN (${sessionIds.map(() => '?').join(', ')})`);
      params.push(...sessionIds);
    }
    if (query.updatedSince !== undefined && Number.isFinite(query.updatedSince)) {
      conditions.push('s.updated_at >= ?');
      params.push(Math.floor(query.updatedSince));
    }
    if (query.pinnedOnly) {
      conditions.push('s.pinned = 1');
    }

    const orderByClause = query.pinnedOnly
      ? `ORDER BY CASE WHEN s.pin_order IS NULL THEN 1 ELSE 0 END ASC,
        s.pin_order DESC,
        s.updated_at DESC,
        s.created_at DESC`
      : 'ORDER BY s.updated_at DESC, s.created_at DESC';

    const rows = this.getAll<CoworkSessionSummaryRow>(
      `
      SELECT ${this.getSessionSummaryColumns()}
      FROM cowork_sessions s
      WHERE ${conditions.join('\n        AND ')}
      ${orderByClause}
      LIMIT ?
    `,
      [...params, limit],
    );
    return rows.map(row => this.mapSessionSummaryRow(row));
  }

  resetRunningSessions(): number {
    const now = Date.now();
    return this.runSessionTransaction(() => {
      const sessionIds = this.getAll<{ id: string }>(
        "SELECT id FROM cowork_sessions WHERE status = 'running'",
      ).map(row => row.id);
      this.sessionProjectionNotifications.capture(sessionIds);
      const result = this.db
        .prepare(
          `
        UPDATE cowork_sessions
        SET status = 'idle', updated_at = ?
        WHERE status = 'running'
      `,
        )
        .run(now);
      const subagentColumns = new Set(
        (this.db.prepare('PRAGMA table_info(subagent_runs)').all() as Array<{ name: string }>).map(col => col.name),
      );
      if (subagentColumns.has('status')) {
        if (subagentColumns.has('ended_at')) {
          this.db
            .prepare(
              `
            UPDATE subagent_runs
            SET status = 'error', ended_at = COALESCE(ended_at, ?)
            WHERE status = 'running'
          `,
            )
            .run(now);
        } else {
          this.db
            .prepare(
              `
            UPDATE subagent_runs
            SET status = 'error'
            WHERE status = 'running'
          `,
            )
            .run();
        }
      }
      return result.changes;
    });
  }

  listRecentCwds(limit: number = 8, actor?: RemoteOwner | null): string[] {
    const filter = scopedSessionVisibilitySql(this.db, actor);
    interface CwdRow {
      cwd: string;
      updated_at: number;
    }

    const rows = this.getAll<CwdRow>(
      `
      SELECT cwd, updated_at
      FROM cowork_sessions s
      WHERE cwd IS NOT NULL AND TRIM(cwd) != '' AND (${filter.sql})
      ORDER BY updated_at DESC
      LIMIT ?
    `,
      [...filter.parameters, Math.max(limit * 8, limit)],
    );

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const normalized = normalizeRecentWorkspacePath(row.cwd);
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      deduped.push(normalized);
      if (deduped.length >= limit) {
        break;
      }
    }

    return deduped;
  }

  countSessionMessages(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as count FROM cowork_messages WHERE session_id = ?')
      .get(sessionId) as { count: number } | undefined;
    return row?.count || 0;
  }

  getTranscriptPageRows(sessionId: string, requestId: string, seqs: number[], linkedSteerCount: number, resultCallIds: string[]): CoworkMessage[] {
    return readTranscriptPageRows(this.db, sessionId, requestId, seqs, linkedSteerCount, resultCallIds);
  }

  getPagedSessionMessages(sessionId: string, limit: number, offset: number): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM (
        SELECT id, type, content, metadata, created_at, sequence, ROWID as rowid_
        FROM cowork_messages
        WHERE session_id = ?
        ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        LIMIT ? OFFSET ?
      )
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid_ ASC
    `,
      [sessionId, limit, offset],
    );

    return rows.map(row => this.parseStoredMessage(sessionId, row));
  }

  /**
   * Start of the turn that the message at `position` (paging order) belongs
   * to: the earliest timestamp from the latest user message at or before that
   * position up to the position itself. A paged window can begin mid-turn, and
   * the renderer needs this to time that turn without loading its first messages.
   */
  getTurnContextAt(sessionId: string, position: number): {
    startTimestamp: number | null;
    usageAnchor: CoworkTurnUsageAnchor | null;
  } {
    if (!Number.isInteger(position) || position < 0) {
      return { startTimestamp: null, usageAnchor: null };
    }
    const rows = this.db
      .prepare<[string, number], { id: string; type: string; created_at: number; metadata: string | null }>(
        `
        SELECT id, type, created_at, CASE WHEN type = 'user' THEN metadata ELSE NULL END AS metadata
        FROM (
          SELECT id, type, created_at, metadata, sequence, ROWID as rowid_
          FROM cowork_messages
          WHERE session_id = ?
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
          LIMIT ?
        )
        ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, rowid_ DESC
      `,
      )
      .iterate(sessionId, position + 1);

    let start: number | null = null;
    let usageAnchor: CoworkTurnUsageAnchor | null = null;
    let firstRow = true;
    for (const row of rows) {
      const timestamp = normalizeMessageTimestamp(Number(row.created_at));
      if (timestamp != null) {
        start = start == null ? timestamp : Math.min(start, timestamp);
      }
      if (row.type === 'user') {
        if (!firstRow) {
          let turnUsage: CoworkTurnUsage | null = null;
          if (row.metadata) {
            try {
              turnUsage = getCoworkTurnUsage(JSON.parse(row.metadata));
            } catch {
              // A malformed user message cannot supply a saved usage summary.
            }
          }
          usageAnchor = { userMessageId: row.id, turnUsage };
        }
        break;
      }
      firstRow = false;
    }
    return { startTimestamp: start, usageAnchor };
  }

  getTurnStartTimestampAt(sessionId: string, position: number): number | null {
    return this.getTurnContextAt(sessionId, position).startTimestamp;
  }

  /**
   * Read a bounded, search-only projection over the full mixed-message order.
   *
   * The page cursor advances over every stored message so each returned
   * user/assistant message keeps the same absolute index used by the ordinary
   * history API. Tool/system content and all metadata stay in the main process;
   * only the assistant thinking flag is evaluated in SQLite.
   */
  getSessionSearchMessagePage(
    sessionId: string,
    limit: number,
    offset: number,
    cursor?: CoworkSearchMessageCursor,
    knownTotal?: number,
  ): CoworkSearchMessagePage {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(COWORK_SEARCH_MESSAGE_PAGE_MAX_SIZE, Math.floor(limit)))
      : COWORK_SEARCH_MESSAGE_PAGE_SIZE;
    const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
    if (safeOffset > 0 && !cursor) {
      throw new Error('Conversation search cursor is required after the first page');
    }
    if (cursor && ![
      cursor.sortValue,
      cursor.createdAt,
      cursor.rowId,
    ].every(value => Number.isFinite(value))) {
      throw new Error('Invalid conversation search cursor');
    }
    const safeKnownTotal = knownTotal !== undefined
      && Number.isFinite(knownTotal)
      && knownTotal >= safeOffset
      ? Math.floor(knownTotal)
      : undefined;
    // The first page establishes the snapshot size. Later keyset pages carry
    // it forward, avoiding an O(history-size) COUNT scan for every page.
    const total = safeKnownTotal ?? this.countSessionMessages(sessionId);
    type SearchProjectionIndexRow = {
      id: string;
      type: string;
      search_content_byte_length: number;
      created_at: number;
      is_thinking: number;
      sort_value: number;
      row_id: number;
    };
    const projection = `
      SELECT
        id,
        type,
        CASE
          WHEN type = 'user' THEN LENGTH(CAST(content AS BLOB))
          WHEN type = 'assistant'
            AND NOT (
              metadata IS NOT NULL
              AND json_valid(metadata) = 1
              AND COALESCE(json_extract(metadata, '$.isThinking'), 0) = 1
            )
          THEN LENGTH(CAST(content AS BLOB))
          ELSE 0
        END AS search_content_byte_length,
        created_at,
        COALESCE(sequence, created_at) AS sort_value,
        ROWID AS row_id,
        CASE
          WHEN type = 'assistant'
            AND metadata IS NOT NULL
            AND json_valid(metadata) = 1
            AND json_extract(metadata, '$.isThinking') = 1
          THEN 1
          ELSE 0
        END AS is_thinking
      FROM cowork_messages
      WHERE session_id = ?
    `;
    const rows = cursor
      ? this.getAll<SearchProjectionIndexRow>(
        `${projection}
          AND COALESCE(sequence, created_at) >= ?
          AND (
            COALESCE(sequence, created_at) > ?
            OR created_at > ?
            OR (created_at = ? AND ROWID > ?)
          )
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
          LIMIT ?
        `,
        [
          sessionId,
          cursor.sortValue,
          cursor.sortValue,
          cursor.createdAt,
          cursor.createdAt,
          cursor.rowId,
          safeLimit,
        ],
      )
      : this.getAll<SearchProjectionIndexRow>(
        `${projection}
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
          LIMIT ?
        `,
        [
          sessionId,
          safeLimit,
        ],
      );

    const isSearchableRow = (row: SearchProjectionIndexRow): boolean => (
      (row.type === 'user' || row.type === 'assistant')
      && row.is_thinking !== 1
    );
    const searchableRows = rows.filter(isSearchableRow);
    let searchContentByteLength = 0;
    for (const row of searchableRows) {
      searchContentByteLength += row.search_content_byte_length;
      if (searchContentByteLength > COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES) break;
    }

    let messages: CoworkSearchMessage[];
    if (searchContentByteLength > COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES) {
      const sentinelRowIndex = rows.findIndex(isSearchableRow);
      if (sentinelRowIndex < 0) {
        throw new Error('Conversation search payload exceeded its budget without content');
      }
      const sentinelRow = rows[sentinelRowIndex];
      messages = [{
        id: sentinelRow.id,
        type: sentinelRow.type as 'user' | 'assistant',
        content: 'x'.repeat(COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS + 1),
        timestamp: sentinelRow.created_at,
        absoluteMessageIndex: safeOffset + sentinelRowIndex,
      }];
    } else {
      type SearchProjectionContentRow = {
        row_id: number;
        search_content: string;
      };
      const contentRows = searchableRows.length > 0
        ? this.getAll<SearchProjectionContentRow>(
          `
            SELECT
              ROWID AS row_id,
              SUBSTR(content, 1, ?) AS search_content
            FROM cowork_messages
            WHERE session_id = ?
              AND ROWID IN (${searchableRows.map(() => '?').join(', ')})
          `,
          [
            COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS + 1,
            sessionId,
            ...searchableRows.map(row => row.row_id),
          ],
        )
        : [];
      const contentByRowId = new Map(
        contentRows.map(row => [row.row_id, row.search_content]),
      );
      messages = rows.flatMap((row, index) => {
        if (!isSearchableRow(row)) return [];
        const content = contentByRowId.get(row.row_id);
        if (content === undefined) {
          throw new Error('Conversation search content changed while reading its page');
        }
        if (!content.trim()) return [];
        return [{
          id: row.id,
          type: row.type as 'user' | 'assistant',
          content,
          timestamp: row.created_at,
          absoluteMessageIndex: safeOffset + index,
        }];
      });
    }

    return {
      messages,
      offset: safeOffset,
      nextOffset: safeOffset + rows.length,
      nextCursor: rows.length > 0
        ? {
          sortValue: rows[rows.length - 1].sort_value,
          createdAt: rows[rows.length - 1].created_at,
          rowId: rows[rows.length - 1].row_id,
        }
        : cursor,
      total,
    };
  }

  /**
   * Read a bounded conversation tail independently from the renderer's mixed-message page.
   * Channel history reconciliation uses this to compare the same-sized user/assistant window
   * returned by the gateway without loading an unbounded transcript into memory.
   */
  getRecentConversationMessages(sessionId: string, limit: number): CoworkMessage[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const boundedLimit = Math.floor(limit);

    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM (
        SELECT id, type, content, metadata, created_at, sequence, ROWID as rowid_
        FROM cowork_messages
        WHERE session_id = ? AND type IN ('user', 'assistant')
        ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC
        LIMIT ?
      )
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid_ ASC
    `,
      [sessionId, boundedLimit],
    );

    return rows.map(row => this.parseStoredMessage(sessionId, row));
  }

  /**
   * Read the complete user/assistant transcript for a rare reconciliation fallback.
   * Routine polling must use getRecentConversationMessages() to keep reads bounded.
   */
  getAllConversationMessages(sessionId: string): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type IN ('user', 'assistant')
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
    `,
      [sessionId],
    );

    return rows.map(row => this.parseStoredMessage(sessionId, row));
  }

  getSessionMessageRailIndex(sessionId: string): CoworkMessageRailIndexItem[] {
    // Offsets are numbered from the order index alone, then only visible rows are read back.
    // Tool rows can carry megabytes of metadata, and sequence/created_at are stored after it:
    // numbering the table rows directly walks every row's overflow pages and materializes
    // the whole session's metadata, which blocked the main process for seconds.
    const rows = this.getAll<{
      id: string;
      type: string;
      preview_content: string;
      content_len: number;
      is_thinking: number;
      created_at: number;
      sequence: number | null;
      message_offset: number;
    }>(
      `
      WITH ordered AS (
        SELECT
          rowid AS row_id,
          ROW_NUMBER() OVER (
            ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid ASC
          ) - 1 AS message_offset
        FROM cowork_messages
        WHERE session_id = ?
      )
      SELECT
        m.id,
        m.type,
        substr(m.content, 1, 2000) AS preview_content,
        length(m.content) AS content_len,
        CASE
          WHEN m.type = 'assistant' AND json_valid(m.metadata)
            AND json_type(m.metadata, '$.isThinking') = 'true' THEN 1
          ELSE 0
        END AS is_thinking,
        m.created_at,
        m.sequence,
        ordered.message_offset
      FROM ordered
      JOIN cowork_messages m ON m.rowid = ordered.row_id
      WHERE m.type IN ('user', 'assistant')
        AND (
          TRIM(m.content) <> ''
          OR (
            m.type = 'user'
            AND json_valid(m.metadata)
            AND (
              json_array_length(m.metadata, '$.localMediaAttachments') > 0
              OR json_array_length(m.metadata, '$.imageAttachmentPreviews') > 0
              OR json_array_length(m.metadata, '$.imageAttachments') > 0
            )
          )
        )
      ORDER BY ordered.message_offset ASC
    `,
      [sessionId],
    );

    const visibleRows = rows.filter(row => row.is_thinking !== 1);

    return visibleRows.map((row, index) => ({
      messageId: row.id,
      type: row.type as 'user' | 'assistant',
      sequence: row.sequence,
      messageOffset: row.message_offset,
      timestamp: row.created_at,
      preview: getCoworkRailPreview(
        row.preview_content,
        row.type === 'user' ? `Turn ${index + 1}` : 'LobsterAI',
        COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
      ),
      contentLen: row.content_len,
    }));
  }

  private getSessionMessages(sessionId: string): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ?
      ORDER BY
        COALESCE(sequence, created_at) ASC,
        created_at ASC,
        ROWID ASC
    `,
      [sessionId],
    );

    return rows.map(row => this.parseStoredMessage(sessionId, row));
  }

  hasMessage(sessionId: string, messageId: string): boolean {
    return this.getOne<{ found: number }>(
      'SELECT 1 AS found FROM cowork_messages WHERE session_id = ? AND id = ?',
      [sessionId, messageId],
    ) !== undefined;
  }

  hasStoredMessage(messageId: string): boolean {
    return this.getOne('SELECT 1 FROM cowork_messages WHERE id = ?', [messageId]) !== undefined;
  }

  getMaxMessageTimestamp(sessionId: string): number | null {
    const row = this.getOne<{ max_ts: number | null }>(
      'SELECT MAX(created_at) AS max_ts FROM cowork_messages WHERE session_id = ?',
      [sessionId],
    );
    return typeof row?.max_ts === 'number' ? row.max_ts : null;
  }

  addMessage(
    sessionId: string,
    message: Omit<CoworkMessage, 'id' | 'timestamp'>,
    timestamp?: number,
    options?: { id?: string },
  ): CoworkMessage {
    const explicitId = options?.id?.trim() || null;
    if (explicitId) {
      const existing = this.getMessage(sessionId, explicitId);
      if (existing) {
        return existing;
      }
    }
    const id = explicitId || uuidv4();
    const now = timestamp ?? Date.now();
    const run = this.remote.messageRunBinding(sessionId);
    if (run) message = { ...message, metadata: { ...message.metadata, remoteRunId: run.runId,
      remoteCommandId: message.type === 'user' ? run.commandId : null } };

    if (message.type === 'user' || message.type === 'assistant') {
      const selection = this.db.prepare('SELECT model_preset_id, model_override FROM cowork_sessions WHERE id = ?')
        .get(sessionId) as { model_preset_id?: string; model_override?: string } | undefined;
      const modelPresetId = parseModelPresetId(selection?.model_preset_id);
      const mobileInput = run ? this.remote.get<{ modelPresetId?: unknown }>(`inputRun:${run.runId}`) : null;
      const mobilePresetId = parseModelPresetId(mobileInput?.modelPresetId);
      if (mobilePresetId) {
        // Mobile execution resolves a virtual route without setting the desktop session preset.
        // Stamp the run's frozen tier on the source message so both UIs share the provenance.
        message = { ...message, metadata: { ...message.metadata, modelPresetId: mobilePresetId } };
      } else if (!Object.prototype.hasOwnProperty.call(mobileInput ?? {}, 'modelPresetId')
        && modelPresetId && selection?.model_override) {
        message = { ...message, metadata: { ...message.metadata, modelPresetId,
          resolvedModelId: selection.model_override.split('/').slice(1).join('/') } };
      }
    }
    const metadata = compactMessageMetadataMedia(message.metadata);

    const seqRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) + 1 as next_seq FROM cowork_messages WHERE session_id = ?',
      )
      .get(sessionId) as { next_seq: number } | undefined;
    const sequence = seqRow?.next_seq ?? 1;

    let telemetry: ReturnType<typeof captureRemoteTelemetry> | null = null;
    try { const owner = this.remote.owner(sessionId); if (owner) telemetry = captureRemoteTelemetry({ remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey,
      localSessionId: sessionId, runId: run?.runId, commandId: run?.commandId }); } catch { /* No trusted telemetry identity. */ }
    try { this.writeSessionProjections([sessionId], () => {
      if (message.type === 'user') this.remote.advanceDeletionGuard(sessionId);
      this.db
        .prepare(
          `
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          sessionId,
          message.type,
          message.content,
          metadata ? JSON.stringify(metadata) : null,
          now,
          sequence,
        );

      this.remote.hintLiveSession(sessionId);
      this.remote.afterCommit(() => telemetry?.emit(message.metadata?.isFinal === true ? RemoteTelemetryEvent.FinalPersisted : RemoteTelemetryEvent.MessagePersisted, {
        messageId: id, writeKind: 'insert', persistOutcome: 'committed', phase: 'local_commit',
      }));

      if (message.type === 'user') this.remote.afterCommit(() => this.remote.markFilesDirty(sessionId));
      if (run && metadata && (message.type === DesktopDeliveryTool.Call || message.type === DesktopDeliveryTool.Result)) {
        this.remote.afterCommit(() => { void observeDesktopTool(this.remote, sessionId, run.runId, id, message.type, metadata); });
      }

      // updated_at drives session list ordering: only user messages may move it,
      // otherwise concurrent streaming runs keep reordering the list.
      if (message.type === 'user') {
        this.db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
      }
    }); } catch (error) {
      telemetry?.emit(RemoteTelemetryEvent.PersistFailed, { writeKind: 'insert', persistOutcome: 'failed', reason: 'STORAGE_UNAVAILABLE' });
      remoteDiagnosticLog('desktop.message.persist_failed', { localSessionId: sessionId, runId: run?.runId,
        commandId: run?.commandId, reason: 'STORAGE_UNAVAILABLE' }, 'error');
      throw error;
    }
    if (!this.db.inTransaction) remoteDiagnosticLog(RemoteTelemetryEvent.MessagePersisted, {
      localSessionId: sessionId, runId: run?.runId, commandId: run?.commandId, result: 'success',
    });

    return {
      id,
      type: message.type,
      content: message.content,
      timestamp: now,
      metadata,
    };
  }

  /**
   * Insert a message before an existing message (by shifting sequences).
   * Used for channel-originated sessions where user messages need to appear
   * before assistant messages that were created during streaming.
   */
  insertMessageBeforeId(
    sessionId: string,
    beforeMessageId: string,
    message: Omit<CoworkMessage, 'id' | 'timestamp'>,
  ): CoworkMessage {
    const id = uuidv4();
    const now = Date.now();

    // Get the target message's sequence
    const targetRow = this.db
      .prepare('SELECT sequence FROM cowork_messages WHERE id = ? AND session_id = ?')
      .get(beforeMessageId, sessionId) as { sequence: number } | undefined;
    const targetSequence = targetRow?.sequence;

    if (targetSequence === undefined) {
      // Fallback to normal append if the target message is not found
      return this.addMessage(sessionId, message);
    }

    this.writeSessionProjections([sessionId], () => {
      // Shift all messages with sequence >= target up by 1
      this.db
        .prepare(
          'UPDATE cowork_messages SET sequence = sequence + 1 WHERE session_id = ? AND sequence >= ?',
        )
        .run(sessionId, targetSequence);

      // Insert at the target's original sequence
      this.db
        .prepare(
          `
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          sessionId,
          message.type,
          message.content,
          serializeMessageMetadata(message.metadata),
          now,
          targetSequence,
        );

      if (message.type === 'user') {
        this.db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
      }
    });

    return {
      id,
      type: message.type,
      content: message.content,
      timestamp: now,
      metadata: message.metadata,
    };
  }

  /**
   * Delete a message from a session.
   * Used by reconciliation to remove duplicate or spurious messages.
   */
  deleteMessage(sessionId: string, messageId: string): boolean {
    return this.remote.transaction(() => {
    const result = this.db
      .prepare('DELETE FROM cowork_messages WHERE id = ? AND session_id = ?')
      .run(messageId, sessionId);
    return result.changes > 0;
    });
  }

  /**
   * Replace all user/assistant messages in a session with the given list.
   * Tool messages (tool_use, tool_result, system) are preserved in their existing positions.
   * Used by history reconciliation to align local state with the authoritative gateway history.
   */
  replaceConversationMessages(
    sessionId: string,
    authoritative: CoworkConversationReplacementEntry[],
  ): void {
    const now = Date.now();

    this.writeSessionProjections([sessionId], () => {
      this.remote.advanceDeletionGuard(sessionId);
      const existingRows = this.db
        .prepare(
          `
          SELECT type, content, created_at
          FROM cowork_messages
          WHERE session_id = ? AND type IN ('user', 'assistant')
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        `,
        )
        .all(sessionId) as Array<{ type: 'user' | 'assistant'; content: string; created_at: number }>;
      const existingTimestamps = new Map<string, number[]>();
      for (const row of existingRows) {
        const timestamp = normalizeMessageTimestamp(Number(row.created_at));
        if (timestamp == null) continue;
        const key = `${row.type}\x1f${row.content}`;
        const timestamps = existingTimestamps.get(key) ?? [];
        timestamps.push(timestamp);
        existingTimestamps.set(key, timestamps);
      }

      // Delete all existing user/assistant messages for this session
      this.db
        .prepare(
          "DELETE FROM cowork_messages WHERE session_id = ? AND type IN ('user', 'assistant')",
        )
        .run(sessionId);

      // Re-insert authoritative messages with correct sequence numbers
      // First, get the current max sequence from remaining messages (tool_use, tool_result, system)
      const seqRow = this.db
        .prepare(
          'SELECT COALESCE(MAX(sequence), 0) as max_seq FROM cowork_messages WHERE session_id = ?',
        )
        .get(sessionId) as { max_seq: number } | undefined;
      let nextSeq = (seqRow?.max_seq ?? 0) + 1;
      let lastUserMessageAt: number | null = null;

      for (const entry of authoritative) {
        const id = uuidv4();
        const baseMetadata = { isStreaming: false, isFinal: true };
        const finalMetadata = entry.metadata
          ? { ...baseMetadata, ...entry.metadata }
          : baseMetadata;
        const existingKey = `${entry.role}\x1f${entry.text}`;
        const matchingExistingTimestamps = existingTimestamps.get(existingKey);
        const existingTimestamp = matchingExistingTimestamps?.shift();
        const messageTimestamp = normalizeMessageTimestamp(entry.timestamp)
          ?? existingTimestamp
          ?? now;
        if (entry.role === 'user') {
          lastUserMessageAt = Math.max(lastUserMessageAt ?? 0, messageTimestamp);
        }
        this.db
          .prepare(
            `
          INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
          )
          .run(
            id,
            sessionId,
            entry.role,
            entry.text,
            JSON.stringify(finalMetadata),
            messageTimestamp,
            nextSeq++,
          );
      }

      // Reconciliation runs repeatedly for channel-synced sessions: assistant
      // output must not reorder the session list, and updated_at never moves
      // backwards. Only a newer user message may advance it.
      if (lastUserMessageAt != null) {
        this.db
          .prepare('UPDATE cowork_sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?')
          .run(lastUserMessageAt, sessionId);
      }
    });
  }

  replaceSessionMessages(
    sessionId: string,
    messages: CoworkMessageReplacementEntry[],
  ): void {
    const now = Date.now();

    this.writeSessionProjections([sessionId], () => {
      this.remote.advanceDeletionGuard(sessionId);
      this.db
        .prepare(
          "DELETE FROM cowork_messages WHERE session_id = ? AND type IN ('user', 'assistant', 'tool_use', 'tool_result')",
        )
        .run(sessionId);

      const insert = this.db.prepare(`
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      const seqRow = this.db
        .prepare(
          'SELECT COALESCE(MAX(sequence), 0) as max_seq FROM cowork_messages WHERE session_id = ?',
        )
        .get(sessionId) as { max_seq: number } | undefined;
      let sequence = (seqRow?.max_seq ?? 0) + 1;
      let lastUserMessageAt: number | null = null;
      for (const message of messages) {
        const messageTimestamp = normalizeMessageTimestamp(message.timestamp) ?? now;
        if (message.type === 'user') {
          lastUserMessageAt = Math.max(lastUserMessageAt ?? 0, messageTimestamp);
        }
        insert.run(
          uuidv4(),
          sessionId,
          message.type,
          message.content,
          serializeMessageMetadata(message.metadata),
          messageTimestamp,
          sequence++,
        );
      }

      if (lastUserMessageAt != null) {
        this.db
          .prepare('UPDATE cowork_sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?')
          .run(lastUserMessageAt, sessionId);
      }
    });
  }

  /**
   * Tool rows that show a media task: its own call and result, and status checks naming the task.
   * Runs on every status poll, so a plain substring test narrows the rows before any JSON parsing.
   */
  findMediaTaskMessages(
    sessionId: string,
    toolCallId: string,
    taskId: string,
  ): Array<{ id: string; metadata: CoworkMessageMetadata }> {
    const rows = this.getAll<{ id: string; metadata: string }>(
      `
      SELECT id, metadata
      FROM cowork_messages
      WHERE session_id = ?
        AND type IN ('tool_use', 'tool_result')
        AND (instr(metadata, ?) > 0 OR instr(metadata, ?) > 0)
        AND json_valid(metadata)
        AND (
          json_extract(metadata, '$.toolUseId') = ?
          OR CAST(json_extract(metadata, '$.toolInput.taskId') AS TEXT) = ?
          OR CAST(json_extract(metadata, '$.toolResultDetails.taskId') AS TEXT) = ?
          OR CAST(json_extract(metadata, '$.mediaStatusDetails.taskId') AS TEXT) = ?
        )
    `,
      [sessionId, toolCallId, taskId, toolCallId, taskId, taskId, taskId],
    );
    return rows.map(row => ({ id: row.id, metadata: JSON.parse(row.metadata) as CoworkMessageMetadata }));
  }

  updateMessage(
    sessionId: string,
    messageId: string,
    updates: { content?: string; metadata?: CoworkMessageMetadata },
  ): void {
    let telemetry: ReturnType<typeof captureRemoteTelemetry> | null = null;
    if (updates.metadata?.isFinal === true) {
      try { const owner = this.remote.owner(sessionId); if (owner) telemetry = captureRemoteTelemetry({ remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey, localSessionId: sessionId, messageId }); } catch { /* No trusted telemetry identity. */ }
    }
    try { return this.remote.transaction(() => {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];

    if (updates.content !== undefined) {
      setClauses.push('content = ?');
      values.push(updates.content);
    }
    if (updates.metadata !== undefined) {
      const original = this.db.prepare('SELECT metadata FROM cowork_messages WHERE id=? AND session_id=?').get(messageId, sessionId) as { metadata?: string } | undefined;
      let metadata: Record<string, unknown> = {};
      try { metadata = JSON.parse(original?.metadata || '{}') || {}; } catch { /* Keep malformed legacy attribution unowned. */ }
      if (metadata.turnOutcome && updates.metadata.turnOutcome === undefined) {
        updates = { ...updates, metadata: { ...updates.metadata, turnOutcome: metadata.turnOutcome as CoworkMessageMetadata['turnOutcome'] } };
      }
      const merged = mergeCoworkMessageMetadata(metadata, updates.metadata);
      // Attribution is owned by the local session transaction, never a runtime patch.
      merged.remoteRunId = metadata.remoteRunId;
      merged.remoteCommandId = metadata.remoteCommandId;
      if (metadata.modelPresetId) {
        merged.modelPresetId = metadata.modelPresetId;
        const mobileInput = typeof metadata.remoteRunId === 'string'
          ? this.remote.get<{ modelPresetId?: unknown }>(`inputRun:${metadata.remoteRunId}`) : null;
        const isMobilePreset = parseModelPresetId(mobileInput?.modelPresetId) === metadata.modelPresetId;
        const hasResolvedModel = typeof metadata.resolvedModelId === 'string' && metadata.resolvedModelId.trim()
          && !parseModelPresetModelId(metadata.resolvedModelId);
        // Only a verified mobile preset may acquire its concrete model during streaming.
        // Desktop provenance keeps its existing immutable behavior, including legacy values.
        if (!isMobilePreset || hasResolvedModel) merged.resolvedModelId = metadata.resolvedModelId;
      }
      setClauses.push('metadata = ?');
      values.push(serializeMessageMetadata(merged));
    }

    if (setClauses.length === 0) return;

    values.push(messageId);
    values.push(sessionId);
    // Intentionally leaves session updated_at untouched: this runs for every
    // streaming delta and would make concurrent runs fight over list order.
    const result = this.db
      .prepare(
        `
      UPDATE cowork_messages
      SET ${setClauses.join(', ')}
      WHERE id = ? AND session_id = ?
    `,
      )
      .run(...values);
    if (result.changes > 0) this.remote.hintLiveSession(sessionId);
    if (result.changes > 0 && telemetry) this.remote.afterCommit(() => telemetry?.emit(updates.metadata?.isFinal === true
      ? RemoteTelemetryEvent.FinalPersisted : RemoteTelemetryEvent.MessagePersisted, { writeKind: 'update', persistOutcome: 'committed', phase: 'local_commit' }));
    }); } catch (error) {
      if (!telemetry) {
        try { const owner = this.remote.owner(sessionId); if (owner) telemetry = captureRemoteTelemetry({ remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey, localSessionId: sessionId, messageId }); } catch { /* Failed storage may also prevent diagnostic attribution. */ }
      }
      telemetry?.emit(RemoteTelemetryEvent.PersistFailed, { writeKind: 'update', persistOutcome: 'failed', reason: 'STORAGE_UNAVAILABLE' });
      throw error;
    }
  }

  /**
   * Finalizes any assistant/thinking messages still marked `isStreaming: true`
   * after a session's run reaches a terminal state via recovery/reconciliation.
   * Uses the partial `idx_cowork_replay_stream` index so normal sessions incur
   * a single empty index lookup.
   */
  finalizeStreamingMessages(sessionId: string): CoworkMessage[] {
    return this.remote.transaction(() => {
      const rows = this.getAll<CoworkMessageRow>(
        `
          SELECT id, type, content, metadata, created_at, sequence
          FROM cowork_messages
          WHERE session_id = ?
            AND type = 'assistant'
            AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.isStreaming') END = 1
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        `,
        [sessionId],
      );
      if (rows.length === 0) return [];
      const updated: CoworkMessage[] = [];
      for (const row of rows) {
        const parsed = this.parseStoredMessage(sessionId, row);
        const nextMetadata: CoworkMessageMetadata = {
          ...(parsed.metadata ?? {}),
          isStreaming: false,
        };
        this.updateMessage(sessionId, row.id, { metadata: nextMetadata });
        updated.push({ ...parsed, metadata: nextMetadata });
      }
      return updated;
    });
  }

  // Config operations
  getConfig(): CoworkConfig {
    const configKeys = [
      'workingDirectory',
      'executionMode',
      'agentEngine',
      'memoryEnabled',
      'memoryImplicitUpdateEnabled',
      'memoryLlmJudgeEnabled',
      'memoryGuardLevel',
      'memoryUserMemoriesMaxItems',
      'skipMissedJobs',
      'openClawHeartbeatEnabled',
      'openClawSkillReviewEnabled',
      'openClawMemoryFlushEnabled',
      'embeddingEnabled',
      'embeddingProvider',
      'embeddingModel',
      'embeddingLocalModelPath',
      'embeddingVectorWeight',
      'embeddingRemoteBaseUrl',
      'embeddingRemoteApiKey',
      'dreamingEnabled',
      'dreamingFrequency',
      'dreamingModel',
      'dreamingTimezone',
    ] as const;
    const configRows = this.getAll<{ key: string; value: string }>(
      `SELECT key, value FROM cowork_config WHERE key IN (${configKeys.map(() => '?').join(', ')})`,
      [...configKeys],
    );
    const cfg = new Map(configRows.map(r => [r.key, r.value]));

    return {
      workingDirectory: cfg.get('workingDirectory') || getDefaultWorkingDirectory(),
      systemPrompt: getDefaultSystemPrompt(),
      executionMode: parseExecutionMode(cfg.get('executionMode')),
      agentEngine: 'dsh' as CoworkAgentEngine,
      memoryEnabled: parseBooleanConfig(cfg.get('memoryEnabled'), DEFAULT_MEMORY_ENABLED),
      memoryImplicitUpdateEnabled: parseBooleanConfig(
        cfg.get('memoryImplicitUpdateEnabled'),
        DEFAULT_MEMORY_IMPLICIT_UPDATE_ENABLED,
      ),
      memoryLlmJudgeEnabled: parseBooleanConfig(
        cfg.get('memoryLlmJudgeEnabled'),
        DEFAULT_MEMORY_LLM_JUDGE_ENABLED,
      ),
      memoryGuardLevel: normalizeMemoryGuardLevel(cfg.get('memoryGuardLevel')),
      memoryUserMemoriesMaxItems: clampMemoryUserMemoriesMaxItems(
        Number(cfg.get('memoryUserMemoriesMaxItems')),
      ),
      skipMissedJobs: parseBooleanConfig(cfg.get('skipMissedJobs'), true),
      openClawHeartbeatEnabled: parseBooleanConfig(cfg.get('openClawHeartbeatEnabled'), false),
      openClawSkillReviewEnabled: parseBooleanConfig(cfg.get('openClawSkillReviewEnabled'), false),
      openClawMemoryFlushEnabled: parseBooleanConfig(cfg.get('openClawMemoryFlushEnabled'), false),
      embeddingEnabled: parseBooleanConfig(cfg.get('embeddingEnabled'), DEFAULT_EMBEDDING_ENABLED),
      embeddingProvider: cfg.get('embeddingProvider') || DEFAULT_EMBEDDING_PROVIDER,
      embeddingModel: cfg.get('embeddingModel') || DEFAULT_EMBEDDING_MODEL,
      embeddingLocalModelPath: cfg.get('embeddingLocalModelPath') || DEFAULT_EMBEDDING_LOCAL_MODEL_PATH,
      embeddingVectorWeight: parseEmbeddingVectorWeight(cfg.get('embeddingVectorWeight')),
      embeddingRemoteBaseUrl: cfg.get('embeddingRemoteBaseUrl') || DEFAULT_EMBEDDING_REMOTE_BASE_URL,
      embeddingRemoteApiKey: cfg.get('embeddingRemoteApiKey') || DEFAULT_EMBEDDING_REMOTE_API_KEY,
      dreamingEnabled: parseBooleanConfig(cfg.get('dreamingEnabled'), DEFAULT_DREAMING_ENABLED),
      dreamingFrequency: cfg.get('dreamingFrequency') || DEFAULT_DREAMING_FREQUENCY,
      dreamingModel: cfg.get('dreamingModel') || DEFAULT_DREAMING_MODEL,
      dreamingTimezone: cfg.get('dreamingTimezone') || DEFAULT_DREAMING_TIMEZONE,
    };
  }

  setConfig(config: CoworkConfigUpdate): void {
    const now = Date.now();

    if (config.workingDirectory !== undefined) {
      this.upsertConfig('workingDirectory', config.workingDirectory, now);
    }
    if (config.executionMode !== undefined) {
      this.upsertConfig('executionMode', config.executionMode, now);
    }
    if (config.agentEngine !== undefined) {
      this.upsertConfig('agentEngine', 'dsh', now);
    }
    if (config.memoryEnabled !== undefined) {
      this.upsertConfig('memoryEnabled', config.memoryEnabled ? '1' : '0', now);
    }
    if (config.memoryImplicitUpdateEnabled !== undefined) {
      this.upsertConfig('memoryImplicitUpdateEnabled', config.memoryImplicitUpdateEnabled ? '1' : '0', now);
    }
    if (config.memoryLlmJudgeEnabled !== undefined) {
      this.upsertConfig('memoryLlmJudgeEnabled', config.memoryLlmJudgeEnabled ? '1' : '0', now);
    }
    if (config.memoryGuardLevel !== undefined) {
      this.upsertConfig('memoryGuardLevel', normalizeMemoryGuardLevel(config.memoryGuardLevel), now);
    }
    if (config.memoryUserMemoriesMaxItems !== undefined) {
      this.upsertConfig('memoryUserMemoriesMaxItems', String(clampMemoryUserMemoriesMaxItems(config.memoryUserMemoriesMaxItems)), now);
    }
    if (config.skipMissedJobs !== undefined) {
      this.upsertConfig('skipMissedJobs', config.skipMissedJobs ? '1' : '0', now);
    }
    if (config.openClawHeartbeatEnabled !== undefined) {
      this.upsertConfig('openClawHeartbeatEnabled', config.openClawHeartbeatEnabled ? '1' : '0', now);
    }
    if (config.openClawSkillReviewEnabled !== undefined) {
      this.upsertConfig('openClawSkillReviewEnabled', config.openClawSkillReviewEnabled ? '1' : '0', now);
    }
    if (config.openClawMemoryFlushEnabled !== undefined) {
      this.upsertConfig('openClawMemoryFlushEnabled', config.openClawMemoryFlushEnabled ? '1' : '0', now);
    }
    if (config.embeddingEnabled !== undefined) {
      this.upsertConfig('embeddingEnabled', config.embeddingEnabled ? '1' : '0', now);
    }
    if (config.embeddingProvider !== undefined) {
      this.upsertConfig('embeddingProvider', String(config.embeddingProvider), now);
    }
    if (config.embeddingModel !== undefined) {
      this.upsertConfig('embeddingModel', String(config.embeddingModel), now);
    }
    if (config.embeddingLocalModelPath !== undefined) {
      this.upsertConfig('embeddingLocalModelPath', String(config.embeddingLocalModelPath), now);
    }
    if (config.embeddingVectorWeight !== undefined) {
      this.upsertConfig('embeddingVectorWeight', String(Math.max(0, Math.min(1, config.embeddingVectorWeight))), now);
    }
    if (config.embeddingRemoteBaseUrl !== undefined) {
      this.upsertConfig('embeddingRemoteBaseUrl', String(config.embeddingRemoteBaseUrl), now);
    }
    if (config.embeddingRemoteApiKey !== undefined) {
      this.upsertConfig('embeddingRemoteApiKey', String(config.embeddingRemoteApiKey), now);
    }
    if (config.dreamingEnabled !== undefined) {
      this.upsertConfig('dreamingEnabled', config.dreamingEnabled ? '1' : '0', now);
    }
    if (config.dreamingFrequency !== undefined) {
      this.upsertConfig('dreamingFrequency', String(config.dreamingFrequency), now);
    }
    if (config.dreamingModel !== undefined) {
      this.upsertConfig('dreamingModel', String(config.dreamingModel), now);
    }
    if (config.dreamingTimezone !== undefined) {
      this.upsertConfig('dreamingTimezone', String(config.dreamingTimezone), now);
    }
  }

  /**
   * Distinct session working directories with activity since the given
   * timestamp. Used by the cowork temp janitor to scope its sweep.
   */
  listRecentSessionCwds(sinceMs: number): string[] {
    const rows = this.getAll<{ cwd: string }>(
      `
      SELECT cwd FROM cowork_sessions
      WHERE cwd IS NOT NULL AND cwd != ''
      GROUP BY cwd
      HAVING MAX(updated_at) >= ?
    `,
      [sinceMs],
    );
    return rows.map(row => row.cwd);
  }

  /** Distinct working directories of the given sessions. */
  listSessionCwds(sessionIds: string[]): string[] {
    if (sessionIds.length === 0) return [];
    const placeholders = sessionIds.map(() => '?').join(', ');
    const rows = this.getAll<{ cwd: string }>(
      `SELECT DISTINCT cwd FROM cowork_sessions WHERE id IN (${placeholders}) AND cwd IS NOT NULL AND cwd != ''`,
      sessionIds,
    );
    return rows.map(row => row.cwd);
  }

  getAppLanguage(): 'zh' | 'en' {
    interface KvRow {
      value: string;
    }

    const row = this.getOne<KvRow>('SELECT value FROM kv WHERE key = ?', ['app_config']);
    if (!row?.value) {
      return 'zh';
    }

    try {
      const config = JSON.parse(row.value) as { language?: string };
      return config.language === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  }

  private mapMemoryRow(row: CoworkUserMemoryRow): CoworkUserMemory {
    return {
      id: row.id,
      text: row.text,
      confidence: Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : 0.7,
      isExplicit: Boolean(row.is_explicit),
      status: (row.status === 'stale' || row.status === 'deleted'
        ? row.status
        : 'created') as CoworkUserMemoryStatus,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    };
  }

  private addMemorySource(memoryId: string, source?: CoworkUserMemorySourceInput): void {
    const now = Date.now();
    this.db
      .prepare(
        `
      INSERT INTO user_memory_sources (id, memory_id, session_id, message_id, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `,
      )
      .run(
        uuidv4(),
        memoryId,
        source?.sessionId || null,
        source?.messageId || null,
        source?.role || 'system',
        now,
      );
  }

  private createOrReviveUserMemory(input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
    source?: CoworkUserMemorySourceInput;
  }): { memory: CoworkUserMemory; created: boolean; updated: boolean } {
    const normalizedText = truncate(normalizeMemoryText(input.text), 360);
    if (!normalizedText) {
      throw new Error('Memory text is required');
    }

    const now = Date.now();
    const fingerprint = buildMemoryFingerprint(normalizedText);
    const confidence = Math.max(
      0,
      Math.min(1, Number.isFinite(input.confidence) ? Number(input.confidence) : 0.75),
    );
    const explicitFlag = input.isExplicit ? 1 : 0;

    let existing = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE fingerprint = ? AND status != 'deleted'
      ORDER BY updated_at DESC
      LIMIT 1
    `,
      [fingerprint],
    );

    if (!existing) {
      const incomingSemanticKey = normalizeMemorySemanticKey(normalizedText);
      if (incomingSemanticKey) {
        const candidates = this.getAll<CoworkUserMemoryRow>(`
          SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
          FROM user_memories
          WHERE status != 'deleted'
          ORDER BY updated_at DESC
          LIMIT 200
        `);
        let bestCandidate: CoworkUserMemoryRow | null = null;
        let bestScore = 0;
        for (const candidate of candidates) {
          const candidateSemanticKey = normalizeMemorySemanticKey(candidate.text);
          if (!candidateSemanticKey) continue;
          const score = scoreMemorySimilarity(candidateSemanticKey, incomingSemanticKey);
          if (score <= bestScore) continue;
          bestScore = score;
          bestCandidate = candidate;
        }
        if (bestCandidate && bestScore >= MEMORY_NEAR_DUPLICATE_MIN_SCORE) {
          existing = bestCandidate;
        }
      }
    }

    if (existing) {
      const mergedText = choosePreferredMemoryText(existing.text, normalizedText);
      const mergedExplicit = existing.is_explicit ? 1 : explicitFlag;
      const mergedConfidence = Math.max(Number(existing.confidence) || 0, confidence);
      this.db
        .prepare(
          `
        UPDATE user_memories
        SET text = ?, fingerprint = ?, confidence = ?, is_explicit = ?, status = 'created', updated_at = ?
        WHERE id = ?
      `,
        )
        .run(
          mergedText,
          buildMemoryFingerprint(mergedText),
          mergedConfidence,
          mergedExplicit,
          now,
          existing.id,
        );
      this.addMemorySource(existing.id, input.source);
      const memory = this.getOne<CoworkUserMemoryRow>(
        `
        SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
        FROM user_memories
        WHERE id = ?
      `,
        [existing.id],
      );
      if (!memory) {
        throw new Error('Failed to reload updated memory');
      }
      return { memory: this.mapMemoryRow(memory), created: false, updated: true };
    }

    const id = uuidv4();
    this.db
      .prepare(
        `
      INSERT INTO user_memories (
        id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, 'created', ?, ?, NULL)
    `,
      )
      .run(id, normalizedText, fingerprint, confidence, explicitFlag, now, now);
    this.addMemorySource(id, input.source);

    const memory = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [id],
    );
    if (!memory) {
      throw new Error('Failed to load created memory');
    }

    return { memory: this.mapMemoryRow(memory), created: true, updated: false };
  }

  listUserMemories(
    options: {
      query?: string;
      status?: CoworkUserMemoryStatus | 'all';
      limit?: number;
      offset?: number;
      includeDeleted?: boolean;
    } = {},
  ): CoworkUserMemory[] {
    const query = normalizeMemoryText(options.query || '');
    const includeDeleted = Boolean(options.includeDeleted);
    const status = options.status || 'all';
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 200)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!includeDeleted && status === 'all') {
      clauses.push(`status != 'deleted'`);
    }
    if (status !== 'all') {
      clauses.push('status = ?');
      params.push(status);
    }
    if (query) {
      clauses.push('LOWER(text) LIKE ?');
      params.push(`%${query.toLowerCase()}%`);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = this.getAll<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `,
      [...params, limit, offset],
    );

    return rows.map(row => this.mapMemoryRow(row));
  }

  createUserMemory(input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
    source?: CoworkUserMemorySourceInput;
  }): CoworkUserMemory {
    const result = this.createOrReviveUserMemory(input);
    return result.memory;
  }

  updateUserMemory(input: {
    id: string;
    text?: string;
    confidence?: number;
    status?: CoworkUserMemoryStatus;
    isExplicit?: boolean;
  }): CoworkUserMemory | null {
    const current = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [input.id],
    );
    if (!current) return null;

    const now = Date.now();
    const nextText =
      input.text !== undefined ? truncate(normalizeMemoryText(input.text), 360) : current.text;
    if (!nextText) {
      throw new Error('Memory text is required');
    }
    const nextConfidence =
      input.confidence !== undefined
        ? Math.max(0, Math.min(1, Number(input.confidence)))
        : Number(current.confidence);
    const nextStatus =
      input.status &&
      (input.status === 'created' || input.status === 'stale' || input.status === 'deleted')
        ? input.status
        : current.status;
    const nextExplicit =
      input.isExplicit !== undefined ? (input.isExplicit ? 1 : 0) : current.is_explicit;

    this.db
      .prepare(
        `
      UPDATE user_memories
      SET text = ?, fingerprint = ?, confidence = ?, is_explicit = ?, status = ?, updated_at = ?
      WHERE id = ?
    `,
      )
      .run(
        nextText,
        buildMemoryFingerprint(nextText),
        nextConfidence,
        nextExplicit,
        nextStatus,
        now,
        input.id,
      );

    const updated = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [input.id],
    );

    return updated ? this.mapMemoryRow(updated) : null;
  }

  deleteUserMemory(id: string): boolean {
    const now = Date.now();
    const memResult = this.db
      .prepare(
        `
      UPDATE user_memories
      SET status = 'deleted', updated_at = ?
      WHERE id = ?
    `,
      )
      .run(now, id);
    this.db
      .prepare(
        `
      UPDATE user_memory_sources
      SET is_active = 0
      WHERE memory_id = ?
    `,
      )
      .run(id);
    return memResult.changes > 0;
  }

  getUserMemoryStats(): CoworkUserMemoryStats {
    const rows = this.getAll<{
      status: string;
      is_explicit: number;
      count: number;
    }>(`
      SELECT status, is_explicit, COUNT(*) AS count
      FROM user_memories
      GROUP BY status, is_explicit
    `);

    const stats: CoworkUserMemoryStats = {
      total: 0,
      created: 0,
      stale: 0,
      deleted: 0,
      explicit: 0,
      implicit: 0,
    };

    for (const row of rows) {
      const count = Number(row.count) || 0;
      stats.total += count;
      if (row.status === 'created') stats.created += count;
      if (row.status === 'stale') stats.stale += count;
      if (row.status === 'deleted') stats.deleted += count;
      if (row.is_explicit) stats.explicit += count;
      else stats.implicit += count;
    }

    return stats;
  }

  autoDeleteNonPersonalMemories(): number {
    const rows = this.getAll<Pick<CoworkUserMemoryRow, 'id' | 'text'>>(
      `SELECT id, text FROM user_memories WHERE status = 'created'`,
    );
    if (rows.length === 0) return 0;

    const now = Date.now();
    let deleted = 0;
    for (const row of rows) {
      if (!shouldAutoDeleteMemoryText(row.text)) {
        continue;
      }
      this.db
        .prepare(
          `
        UPDATE user_memories
        SET status = 'deleted', updated_at = ?
        WHERE id = ?
      `,
        )
        .run(now, row.id);
      this.db
        .prepare(
          `
        UPDATE user_memory_sources
        SET is_active = 0
        WHERE memory_id = ?
      `,
        )
        .run(row.id);
      deleted += 1;
    }

    return deleted;
  }

  reconcileStaleTurnUsages(now = Date.now()): { settled: number; cleared: number } {
    const rows = this.getAll<{ id: string; session_id: string; metadata: string }>(
      `
      SELECT id, session_id, metadata
      FROM cowork_messages
      WHERE type = 'user'
        AND metadata LIKE '%"turnUsage"%'
        AND (metadata LIKE '%"partial"%' OR metadata LIKE '%"failed"%')
    `,
    );
    if (rows.length === 0) return { settled: 0, cleared: 0 };

    let settled = 0;
    let cleared = 0;
    this.remote.transaction(() => {
      const updateStmt = this.db.prepare(
        'UPDATE cowork_messages SET metadata = ? WHERE id = ? AND session_id = ?',
      );
      for (const row of rows) {
        let metadata: Record<string, unknown> | null = null;
        try {
          const parsed: unknown = JSON.parse(row.metadata);
          metadata = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
        } catch {
          continue;
        }
        if (!metadata) continue;
        const reconciled = reconcileStaleTurnUsage(metadata, now);
        if (!reconciled.changed) continue;

        const nextMetadata: Record<string, unknown> = { ...metadata };
        if (reconciled.turnUsage === null) {
          delete nextMetadata.turnUsage;
          cleared += 1;
        } else {
          nextMetadata.turnUsage = reconciled.turnUsage;
          settled += 1;
        }
        updateStmt.run(serializeMessageMetadata(nextMetadata as CoworkMessageMetadata), row.id, row.session_id);
      }
    });
    return { settled, cleared };
  }

  markMemorySourcesInactiveBySession(sessionId: string): void {
    this.db
      .prepare(
        `
      UPDATE user_memory_sources
      SET is_active = 0
      WHERE session_id = ? AND is_active = 1
    `,
      )
      .run(sessionId);
  }

  markOrphanImplicitMemoriesStale(): void {
    const now = Date.now();
    this.db
      .prepare(
        `
      UPDATE user_memories
      SET status = 'stale', updated_at = ?
      WHERE is_explicit = 0
        AND status = 'created'
        AND NOT EXISTS (
          SELECT 1
          FROM user_memory_sources s
          WHERE s.memory_id = user_memories.id AND s.is_active = 1
        )
    `,
      )
      .run(now);
  }

  private getLatestMessageByType(sessionId: string, type: 'user' | 'assistant'): string {
    const row = this.getOne<{ content: string }>(
      `
      SELECT content
      FROM cowork_messages
      WHERE session_id = ? AND type = ?
      ORDER BY created_at DESC, ROWID DESC
      LIMIT 1
    `,
      [sessionId, type],
    );
    return truncate((row?.content || '').replace(/\s+/g, ' ').trim(), 280);
  }

  conversationSearch(options: {
    query: string;
    maxResults?: number;
    before?: string;
    after?: string;
  }): CoworkConversationSearchRecord[] {
    const terms = extractConversationSearchTerms(options.query);
    if (terms.length === 0) return [];

    const maxResults = Math.max(1, Math.min(10, Math.floor(options.maxResults ?? 5)));
    const beforeMs = parseTimeToMs(options.before);
    const afterMs = parseTimeToMs(options.after);

    const likeClauses = terms.map(() => 'LOWER(m.content) LIKE ?');
    const clauses: string[] = ["m.type IN ('user', 'assistant')", `(${likeClauses.join(' OR ')})`];
    const params: Array<string | number> = terms.map(term => `%${term}%`);

    if (beforeMs !== null) {
      clauses.push('m.created_at < ?');
      params.push(beforeMs);
    }
    if (afterMs !== null) {
      clauses.push('m.created_at > ?');
      params.push(afterMs);
    }

    const rows = this.getAll<{
      session_id: string;
      title: string;
      updated_at: number;
      type: string;
      content: string;
      created_at: number;
    }>(
      `
      SELECT m.session_id, s.title, s.updated_at, m.type, m.content, m.created_at
      FROM cowork_messages m
      INNER JOIN cowork_sessions s ON s.id = m.session_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY m.created_at DESC
      LIMIT ?
    `,
      [...params, maxResults * 40],
    );

    const bySession = new Map<string, CoworkConversationSearchRecord>();
    for (const row of rows) {
      if (!row.session_id) continue;
      let current = bySession.get(row.session_id);
      if (!current) {
        current = {
          sessionId: row.session_id,
          title: row.title || 'Untitled',
          updatedAt: Number(row.updated_at) || 0,
          url: `https://claude.ai/chat/${row.session_id}`,
          human: '',
          assistant: '',
        };
        bySession.set(row.session_id, current);
      }

      const snippet = truncate((row.content || '').replace(/\s+/g, ' ').trim(), 280);
      if (row.type === 'user' && !current.human) {
        current.human = snippet;
      }
      if (row.type === 'assistant' && !current.assistant) {
        current.assistant = snippet;
      }

      if (bySession.size >= maxResults) {
        const complete = Array.from(bySession.values()).every(
          entry => entry.human && entry.assistant,
        );
        if (complete) break;
      }
    }

    const records = Array.from(bySession.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, maxResults)
      .map(entry => ({
        ...entry,
        human: entry.human || this.getLatestMessageByType(entry.sessionId, 'user'),
        assistant: entry.assistant || this.getLatestMessageByType(entry.sessionId, 'assistant'),
      }));

    return records;
  }

  recentChats(options: {
    n?: number;
    sortOrder?: 'asc' | 'desc';
    before?: string;
    after?: string;
  }): CoworkConversationSearchRecord[] {
    const n = Math.max(1, Math.min(20, Math.floor(options.n ?? 3)));
    const sortOrder = options.sortOrder === 'asc' ? 'asc' : 'desc';
    const beforeMs = parseTimeToMs(options.before);
    const afterMs = parseTimeToMs(options.after);

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (beforeMs !== null) {
      clauses.push('updated_at < ?');
      params.push(beforeMs);
    }
    if (afterMs !== null) {
      clauses.push('updated_at > ?');
      params.push(afterMs);
    }

    const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = this.getAll<{
      id: string;
      title: string;
      updated_at: number;
    }>(
      `
      SELECT id, title, updated_at
      FROM cowork_sessions
      ${whereClause}
      ORDER BY updated_at ${sortOrder.toUpperCase()}
      LIMIT ?
    `,
      [...params, n],
    );

    return rows.map(row => ({
      sessionId: row.id,
      title: row.title || 'Untitled',
      updatedAt: Number(row.updated_at) || 0,
      url: `https://claude.ai/chat/${row.id}`,
      human: this.getLatestMessageByType(row.id, 'user'),
      assistant: this.getLatestMessageByType(row.id, 'assistant'),
    }));
  }

  // ========== Agent CRUD ==========

  listAgents(): Agent[] {
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      system_prompt: string;
      identity: string;
      model: string;
      thinking_level?: string | null;
      working_directory?: string | null;
      icon: string;
      icon_customized?: number | null;
      skill_ids: string;
      subagent_collaboration_mode?: string | null;
      subagent_allow_agent_ids?: string | null;
      enabled: number;
      pinned?: number | null;
      pin_order?: number | null;
      sort_order?: number | null;
      is_default: number;
      source: string;
      preset_id: string;
      created_at: number;
      updated_at: number;
    }

    const rows = this.getAll<AgentRow>(`
      SELECT * FROM agents
      ORDER BY COALESCE(sort_order, 2147483647) ASC, is_default DESC, created_at ASC
    `);

    return rows.map(row => this.mapAgentRow(row));
  }

  getAgent(id: string): Agent | null {
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      system_prompt: string;
      identity: string;
      model: string;
      thinking_level?: string | null;
      working_directory?: string | null;
      icon: string;
      icon_customized?: number | null;
      skill_ids: string;
      subagent_collaboration_mode?: string | null;
      subagent_allow_agent_ids?: string | null;
      enabled: number;
      pinned?: number | null;
      pin_order?: number | null;
      sort_order?: number | null;
      is_default: number;
      source: string;
      preset_id: string;
      created_at: number;
      updated_at: number;
    }

    const row = this.getOne<AgentRow>(`SELECT * FROM agents WHERE id = ?`, [id]);
    if (!row) return null;
    return this.mapAgentRow(row);
  }

  listVisibleAgents(actor: RemoteOwner | null): Agent[] {
    return this.listAgents().filter(agent => this.agentOwnership.canView(agent.id, actor));
  }

  getVisibleAgent(id: string, actor: RemoteOwner | null): Agent | null {
    return this.agentOwnership.canView(id, actor) ? this.getAgent(id) : null;
  }

  assertAgentAccess(id: string, actor: RemoteOwner | null): void {
    this.agentOwnership.assertAccess(id, actor);
    if (!this.getAgent(id)) throw new AgentAccessError(AgentAccessErrorCode.Unavailable);
  }

  createAgent(
    request: CreateAgentRequest,
    owner: RemoteOwner | null = this.remoteCreationOwner(),
    options: { syncEnabled?: boolean } = {},
  ): Agent {
    const id = request.id || uuidv4();
    const now = Date.now();
    if (id === AgentId.Main || this.getAgent(id) || this.agentOwnership.get(id)
      || this.listSessionIdsByAgent(id).length > 0) {
      throw new AgentAccessError(AgentAccessErrorCode.IdentityReused);
    }
    const collaborationAllowlist = JSON.stringify(normalizeStringIdList(request.subagentAllowAgentIds));

    this.agentOwnership.transaction(() => {
      this.db
        .prepare(
          `
        INSERT INTO agents (id, name, description, system_prompt, identity, model, model_selection_mode, thinking_level, working_directory, icon, icon_customized, skill_ids, subagent_collaboration_mode, subagent_allow_agent_ids, subagent_allow_agent_ids_snapshot, enabled, is_default, source, preset_id, preset_revision, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          request.name,
          request.description || '',
          request.systemPrompt || '',
          request.identity || '',
          request.model || '',
          request.modelSelectionMode ?? AgentModelSelectionMode.Explicit,
          normalizeAgentThinkingLevel(request.thinkingLevel),
          request.workingDirectory || '',
          normalizeAgentAvatarIcon(request.icon),
          usesManagedPresetAvatar({ id, source: request.source, iconCustomized: false }) ? 0 : 1,
          JSON.stringify(normalizeStringIdList(request.skillIds)),
          normalizeSubagentCollaborationMode(request.subagentCollaborationMode),
          collaborationAllowlist,
          collaborationAllowlist,
          request.source || 'custom',
          request.presetId || '',
          request.presetRevision ?? null,
          this.getNextAgentSortOrder(),
          now,
          now,
        );
      const syncEnabled = options.syncEnabled ?? (owner ? this.remoteCloudSyncEnabled(owner) : false);
      this.agentOwnership.assignNew(id, owner, { syncEnabled });
    });
    return this.getAgent(id)!;
  }

  backfillEmptyAgentModels(modelId: string): number {
    const normalizedModelId = modelId.trim();
    if (!normalizedModelId) return 0;

    const result = this.agentOwnership.transaction(() => this.db
      .prepare("UPDATE agents SET model = ?, updated_at = ? WHERE TRIM(COALESCE(model, '')) = '' AND model_selection_mode != ?")
      .run(normalizedModelId, Date.now(), AgentModelSelectionMode.Inherit));

    return result.changes;
  }

  updateAgent(id: string, updates: UpdateAgentRequest, actor?: RemoteOwner | null): Agent | null {
    if (actor !== undefined) this.assertAgentAccess(id, actor);
    const existing = this.getAgent(id);
    if (!existing) return null;

    const now = Date.now();
    const setClauses: string[] = ['updated_at = ?'];
    const values: (string | number | null)[] = [now];

    if (updates.name !== undefined) {
      setClauses.push('name = ?');
      values.push(updates.name);
    }
    if (updates.description !== undefined) {
      setClauses.push('description = ?');
      values.push(updates.description);
    }
    if (updates.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(updates.systemPrompt);
    }
    if (updates.identity !== undefined) {
      setClauses.push('identity = ?');
      values.push(updates.identity);
    }
    if (updates.model !== undefined) {
      setClauses.push('model = ?');
      values.push(updates.model);
    }
    if (updates.modelSelectionMode !== undefined) {
      setClauses.push('model_selection_mode = ?');
      values.push(updates.modelSelectionMode);
    }
    if (updates.thinkingLevel !== undefined) {
      setClauses.push('thinking_level = ?');
      values.push(normalizeAgentThinkingLevel(updates.thinkingLevel));
    }
    if (updates.workingDirectory !== undefined) {
      setClauses.push('working_directory = ?');
      values.push(updates.workingDirectory);
    }
    if (updates.icon !== undefined) {
      const icon = normalizeAgentAvatarIcon(updates.icon);
      setClauses.push('icon = ?', 'icon_customized = ?');
      values.push(icon, icon !== existing.icon || existing.iconCustomized ? 1 : 0);
    }
    if (updates.skillIds !== undefined) {
      setClauses.push('skill_ids = ?');
      values.push(JSON.stringify(normalizeStringIdList(updates.skillIds)));
    }
    if (updates.subagentCollaborationMode !== undefined) {
      setClauses.push('subagent_collaboration_mode = ?');
      values.push(normalizeSubagentCollaborationMode(updates.subagentCollaborationMode));
    }
    if (updates.subagentAllowAgentIds !== undefined) {
      const collaborationAllowlist = JSON.stringify(normalizeStringIdList(updates.subagentAllowAgentIds));
      setClauses.push('subagent_allow_agent_ids = ?', 'subagent_allow_agent_ids_snapshot = ?');
      values.push(collaborationAllowlist, collaborationAllowlist);
    }
    if (updates.enabled !== undefined) {
      setClauses.push('enabled = ?');
      values.push(updates.enabled ? 1 : 0);
    }
    if (updates.pinned !== undefined) {
      setClauses.push('pinned = ?');
      values.push(updates.pinned ? 1 : 0);
      if (updates.pinned) {
        const currentPinOrder = existing.pinOrder ?? null;
        const nextPinOrder = currentPinOrder ?? this.getNextAgentPinOrder();
        setClauses.push('pin_order = ?');
        values.push(nextPinOrder);
      } else {
        setClauses.push('pin_order = NULL');
      }
    }
    if (updates.sortOrder !== undefined) {
      setClauses.push('sort_order = ?');
      values.push(updates.sortOrder);
    }

    values.push(id);
    this.agentOwnership.transaction(() => this.remote.transaction(() => {
      if (actor !== undefined) this.assertAgentAccess(id, actor);
      this.db.prepare(`UPDATE agents SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
    }));
    return this.getAgent(id);
  }

  hasRunningExpertTask(agentId: string, actor?: RemoteOwner | null): boolean {
    const access = scopedSessionVisibilitySql(this.db, actor);
    return Boolean(this.getOne(
      `SELECT 1 FROM cowork_sessions s WHERE s.agent_id = ? AND s.status = ? AND ${access.sql}
       UNION ALL SELECT 1 FROM subagent_runs r JOIN cowork_sessions s ON s.id = r.parent_session_id
       WHERE r.status = ? AND (r.agent_id = ? OR s.agent_id = ?) AND ${access.sql} LIMIT 1`,
      [agentId, CoworkSessionStatusValue.Running, ...access.parameters,
        CoworkSessionStatusValue.Running, agentId, agentId, ...access.parameters],
    ));
  }

  /** Replace only the fields owned by the official expert, keeping its instance and sessions. */
  saveExpertDefaults(agent: Pick<Agent, 'id' | 'name' | 'description' | 'systemPrompt' | 'identity' | 'icon'
    | 'iconCustomized' | 'skillIds' | 'presetRevision'>): void {
    this.agentOwnership.transaction(() => this.db.prepare(`UPDATE agents SET name = ?, description = ?, system_prompt = ?, identity = ?,
      icon = ?, icon_customized = ?, skill_ids = ?, preset_revision = ?, updated_at = ?
      WHERE id = ? AND source = ?`).run(agent.name, agent.description, agent.systemPrompt, agent.identity,
      agent.icon, agent.iconCustomized ? 1 : 0, JSON.stringify(agent.skillIds), agent.presetRevision ?? null,
      Date.now(), agent.id, AgentSource.Preset));
  }

  dismissPresetUpdate(agentId: string, revision: number): boolean {
    if (!Number.isSafeInteger(revision) || revision <= 0) return false;
    return this.agentOwnership.transaction(() => this.db.prepare(`UPDATE agents SET dismissed_preset_revision = ?
      WHERE id = ? AND source = ? AND COALESCE(preset_revision, 0) < ?
      AND COALESCE(dismissed_preset_revision, 0) <= ?`)
      .run(revision, agentId, AgentSource.Preset, revision, revision).changes > 0);
  }

  setExpertRevision(agentId: string, revision: number): boolean {
    return this.agentOwnership.transaction(() => this.db.prepare('UPDATE agents SET preset_revision = ? WHERE id = ? AND source = ?')
      .run(revision, agentId, AgentSource.Preset).changes > 0);
  }

  /** Cosmetic catalog refresh: never overwrite a user-owned avatar. */
  updatePresetAgentAvatar(id: string, icon: string, actor?: RemoteOwner | null): Agent | null {
    if (actor !== undefined) this.assertAgentAccess(id, actor);
    const existing = this.getAgent(id);
    if (!usesManagedPresetAvatar(existing)) return existing;
    const normalized = normalizeAgentAvatarIcon(icon);
    if (existing?.icon !== normalized) {
      this.agentOwnership.transaction(() => {
        if (actor !== undefined) this.assertAgentAccess(id, actor);
        this.db.prepare('UPDATE agents SET icon = ?, icon_customized = 0, updated_at = ? WHERE id = ?')
          .run(normalized, Date.now(), id);
      });
    }
    return this.getAgent(id);
  }

  reorderAgents(agentIds: string[], actor?: RemoteOwner | null): Agent[] {
    const visible = () => actor === undefined ? this.listAgents() : this.listVisibleAgents(actor);
    if (actor !== undefined) agentIds.forEach(id => this.assertAgentAccess(id, actor));
    const normalizedIds = Array.from(new Set(agentIds.map(id => id.trim()).filter(Boolean)));
    if (normalizedIds.length === 0) return visible();

    const existingAgents = visible();
    const existingIds = new Set(existingAgents.map(agent => agent.id));
    const orderedIds = normalizedIds.filter(id => existingIds.has(id));
    if (orderedIds.length === 0) return visible();
    const orderedIdSet = new Set(orderedIds);
    const finalIds = [
      ...orderedIds,
      ...existingAgents
        .map(agent => agent.id)
        .filter(id => !orderedIdSet.has(id)),
    ];

    const now = Date.now();
    const updateSortOrder = this.db.prepare('UPDATE agents SET sort_order = ?, updated_at = ? WHERE id = ?');
    const reorder = this.db.transaction((ids: string[]) => {
      ids.forEach((id, index) => {
        updateSortOrder.run(index + 1, now, id);
      });
    });
    this.agentOwnership.transaction(() => reorder(finalIds));
    return visible();
  }

  private pruneDeletedCollaboratorReferences(deletedAgentId: string): void {
    const rows = this.db.prepare(
      'SELECT id, subagent_allow_agent_ids, subagent_allow_agent_ids_snapshot FROM agents',
    ).all() as Array<{
      id: string;
      subagent_allow_agent_ids: string | null;
      subagent_allow_agent_ids_snapshot: string | null;
    }>;
    const now = Date.now();
    const updateStmt = this.db.prepare(
      'UPDATE agents SET subagent_allow_agent_ids = ?, subagent_allow_agent_ids_snapshot = ?, updated_at = ? WHERE id = ?',
    );
    for (const row of rows) {
      const currentIds = parseStringIdList(row.subagent_allow_agent_ids);
      const snapshotIds = parseStringIdList(row.subagent_allow_agent_ids_snapshot);
      const nextIds = currentIds.filter(agentId => agentId !== deletedAgentId);
      const nextSnapshotIds = snapshotIds.filter(agentId => agentId !== deletedAgentId);
      if (nextIds.length !== currentIds.length || nextSnapshotIds.length !== snapshotIds.length) {
        updateStmt.run(JSON.stringify(nextIds), JSON.stringify(nextSnapshotIds), now, row.id);
      }
    }
  }

  deleteAgent(id: string, actor: RemoteOwner | null = this.remoteCreationOwner()): boolean {
    if (id === AgentId.Main) return false; // Cannot delete default agent

    if (!this.getAgent(id)) return false;
    const deleted = this.runSessionTransaction(() => this.agentOwnership.transaction((): boolean => {
      this.agentOwnership.assertDeletable(id, actor);
      const result = this.db.prepare('DELETE FROM agents WHERE id = ? AND is_default = 0').run(id);
      if (result.changes === 0) {
        return false;
      }

      this.pruneDeletedCollaboratorReferences(id);
      this.deleteSessionsForAgent(id);
      return true;
    }));

    if (deleted) {
      this.agentOwnership.flushChanges();
      this.markOrphanImplicitMemoriesStale();
    }
    return deleted;
  }

  private mapAgentRow(row: {
    id: string;
    name: string;
    description: string;
    system_prompt: string;
    identity: string;
    model: string;
    model_selection_mode?: string;
    thinking_level?: string | null;
    working_directory?: string | null;
    icon: string;
    icon_customized?: number | null;
    skill_ids: string;
    subagent_collaboration_mode?: string | null;
    subagent_allow_agent_ids?: string | null;
    enabled: number;
    pinned?: number | null;
    pin_order?: number | null;
    sort_order?: number | null;
    is_default: number;
    source: string;
    preset_id: string;
    preset_revision?: number | null;
    dismissed_preset_revision?: number | null;
    created_at: number;
    updated_at: number;
  }): Agent {
    const skillIds = parseStringIdList(row.skill_ids);
    const subagentCollaborationMode = normalizeSubagentCollaborationMode(row.subagent_collaboration_mode);
    const subagentAllowAgentIds = parseStringIdList(row.subagent_allow_agent_ids);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      systemPrompt: row.system_prompt,
      identity: row.identity,
      model: row.model,
      modelSelectionMode: row.model_selection_mode === AgentModelSelectionMode.Inherit
        ? AgentModelSelectionMode.Inherit : AgentModelSelectionMode.Explicit,
      thinkingLevel: parseModelThinkingLevel(row.thinking_level) ?? '',
      workingDirectory: row.working_directory || '',
      icon: row.icon,
      iconCustomized: !usesManagedPresetAvatar({
        id: row.id, source: row.source as AgentSource, presetId: row.preset_id, icon: row.icon,
        iconCustomized: row.icon_customized == null ? undefined : Boolean(row.icon_customized),
      }),
      skillIds,
      subagentCollaborationMode,
      subagentAllowAgentIds,
      enabled: Boolean(row.enabled),
      pinned: Boolean(row.pinned),
      pinOrder: row.pinned ? (row.pin_order ?? null) : null,
      sortOrder: row.sort_order ?? null,
      isDefault: Boolean(row.is_default),
      source: row.source as AgentSource,
      presetId: row.preset_id,
      presetRevision: row.preset_revision ?? undefined,
      dismissedPresetRevision: row.dismissed_preset_revision ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getClaudeSessionId(id: string): string | null {
    this.claudeSessionIdStmt ??= this.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?');
    const row = this.claudeSessionIdStmt.get(id) as { claude_session_id: string | null } | undefined;
    return row?.claude_session_id ?? null;
  }

  getSessionIdByClaudeSessionId(claudeSessionId: string): string | null {
    const normalized = claudeSessionId.trim();
    if (!normalized) return null;
    const row = this.getOne<{ id: string }>(
      'SELECT id FROM cowork_sessions WHERE claude_session_id = ? LIMIT 1',
      [normalized],
    );
    return row?.id ?? null;
  }

  getSessionIdByScheduledTaskId(scheduledTaskId: string, agentId: string, actor?: RemoteOwner | null): string | null {
    return this.findScheduledTaskSession(scheduledTaskId, agentId, scopedSessionVisibilitySql(this.db, actor));
  }

  private findScheduledTaskSession(scheduledTaskId: string, agentId: string, access: AutomationSessionFilter): string | null {
    const normalizedTaskId = scheduledTaskId.trim();
    const normalizedAgentId = agentId.trim() || AgentId.Main;
    if (!normalizedTaskId) return null;

    const row = this.getOne<{ id: string }>(
      `SELECT id
       FROM cowork_sessions s
       WHERE scheduled_task_id = ?
         AND parent_session_id IS NULL
         AND ${UNFOLDED_SCHEDULED_SESSION_SQL}
         AND ${access.sql}
         AND COALESCE(NULLIF(TRIM(agent_id), ''), ?) = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [normalizedTaskId, ...access.parameters, AgentId.Main, normalizedAgentId],
    );
    return row?.id ?? null;
  }

  prepareScheduledTaskSession(options: {
    taskId: string; agentId: string; title: string; cwd: string; modelOverride?: string; systemPrompt?: string;
  }): string {
    const { taskId, agentId, title, cwd, modelOverride, systemPrompt } = options;
    return this.runSessionTransaction(() => {
      const sourceId = scheduledAutomationSourceId(taskId);
      const ownership = automationSessionOptions(this, sourceId);
      const existing = this.findScheduledTaskSession(taskId, agentId, this.remote.publicationOrigins.automationSessionFilter(sourceId, ownership.owner));
      if (existing) {
        this.remote.assertActor(existing, ownership.owner);
        this.remote.assertNoDeletionEffect(existing);
        const session = this.getOne<{ status: string }>('SELECT status FROM cowork_sessions WHERE id = ?', [existing]);
        if (session?.status === CoworkSessionStatusValue.Running) {
          throw new ScheduledConversationBusy(existing);
        }
        this.updateSession(existing, {
          cwd,
          modelOverride: modelOverride ?? '',
          modelPresetId: null,
          ...(systemPrompt !== undefined ? { systemPrompt } : {}),
        });
        return existing;
      }
      return this.createSession(title, cwd, systemPrompt, 'auto', undefined, agentId, modelOverride, {
        scheduledTaskId: taskId, ...ownership,
      }).id;
    });
  }

  getScheduledRunSession(sessionId: string, runId: string): CoworkSession | null {
    const session = this.getSession(sessionId, 0);
    if (!session) return null;
    const messages = this.getScheduledRunMessages(sessionId, runId);
    return messages.length ? { ...session, messages, messagesOffset: 0, totalMessages: messages.length } : null;
  }

  getScheduledRunSummary(sessionId: string, runId: string): string {
    return this.getScheduledRunMessages(sessionId, runId, true)[0]?.content.trim() ?? '';
  }

  /** The scheduler run ID is also the request ID on its opening user message. */
  private getScheduledRunMessages(sessionId: string, runId: string, lastReplyOnly = false): CoworkMessage[] {
    const anchor = this.getOne<{ sequence: number }>(`
      SELECT sequence FROM cowork_messages
      WHERE session_id = ? AND type = 'user'
        AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.requestId') END = ?
      LIMIT 1`, [sessionId, runId]);
    let bounds: string;
    let params: (number | string)[];
    if (anchor) {
      bounds = `sequence >= ? AND sequence < COALESCE((
        SELECT MIN(sequence) FROM cowork_messages WHERE session_id = ? AND type = 'user' AND sequence > ?
      ), 9223372036854775807)`;
      params = [anchor.sequence, sessionId, anchor.sequence];
    } else {
      // Earlier releases did not use the run ID as the request ID. Their run
      // ledger still identifies the original conversation and execution window.
      const run = this.getOne<{ started_at: string; finished_at: string | null }>(`
        SELECT started_at, finished_at FROM lobster_scheduled_task_runs WHERE id = ? AND session_id = ?
      `, [runId, sessionId]);
      if (!run?.finished_at) return [];
      bounds = 'created_at BETWEEN ? AND ?';
      params = [Date.parse(run.started_at), Date.parse(run.finished_at)];
    }
    const selection = lastReplyOnly
      ? `AND type = 'assistant' AND trim(content, char(9, 10, 13, 32)) != ''
         AND COALESCE(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.isThinking') END, 0) != 1
         ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC LIMIT 1`
      : 'ORDER BY COALESCE(sequence, created_at), created_at, ROWID';
    const rows = this.getAll<CoworkMessageRow>(`
      SELECT id, type, content, metadata, created_at, sequence FROM cowork_messages
      WHERE session_id = ? AND ${bounds} ${selection}
    `, [sessionId, ...params]);
    return rows.map(row => this.parseStoredMessage(sessionId, row));
  }

  upsertSubagentChildSession(options: UpsertSubagentChildSessionOptions): CoworkSession {
    const existing = this.getSession(options.id, 0);
    const parent = this.getSession(options.parentSessionId, 0);
    if (!parent) throw new AgentAccessError(AgentAccessErrorCode.Unavailable);
    const actor = this.remote.owner(parent.id);
    this.remote.assertActor(parent.id, actor);
    this.assertAgentAccess(parent.agentId || AgentId.Main, actor);
    this.assertAgentAccess(options.agentId, actor);
    if (existing) {
      const childOwner = this.remote.owner(existing.id);
      this.remote.assertActor(existing.id, actor);
      if (existing.parentSessionId !== parent.id || existing.agentId !== options.agentId
        || !(actor === null && childOwner === null) && !sameOwner(actor, childOwner)) {
        throw new AgentAccessError(AgentAccessErrorCode.Unavailable);
      }
    }
    // This method does not yield between the gate check and its transactional write.
    if (ownershipOperationGate.isAssociating({ agentIds: [parent.agentId || AgentId.Main, options.agentId], sessionIds: [parent.id, options.id] })) {
      throw new AgentAccessError(AgentAccessErrorCode.Busy);
    }
    const agent = this.getAgent(options.agentId);
    const now = Date.now();
    const createdAt = options.createdAt ?? existing?.createdAt ?? now;
    const title = options.title.trim() || agent?.name || options.agentId;
    const cwd = parent?.cwd || agent?.workingDirectory || '';
    // OpenClaw gives the child run its agent's persona from the workspace SOUL.md.
    // The stored value may be stale and would be injected again on continuation.
    const systemPrompt = '';
    const modelOverride = existing?.modelOverride || '';
    const executionMode = parent?.executionMode || 'local';
    const permissionPreset = existing?.permissionPreset ?? parent?.permissionPreset ?? null;
    const activeSkillIds = agent?.skillIds ?? [];
    const status = options.status ?? 'running';

    this.writeSessionProjections([options.id], () => {
      if (!existing) this.remote.inheritNew(options.id, options.parentSessionId);
      if (existing) {
        this.db
          .prepare(
            `
            UPDATE cowork_sessions
            SET title = ?,
                claude_session_id = ?,
                status = ?,
                cwd = ?,
                system_prompt = ?,
                model_override = ?,
                execution_mode = ?,
                permission_preset = ?,
                active_skill_ids = ?,
                agent_id = ?,
                parent_session_id = ?,
                updated_at = ?
            WHERE id = ?
          `,
          )
          .run(
            title,
            options.childSessionKey,
            status,
            cwd,
            systemPrompt,
            modelOverride,
            executionMode,
            permissionPreset,
            JSON.stringify(activeSkillIds),
            options.agentId,
            options.parentSessionId,
            now,
            options.id,
          );
      } else {
        this.db
          .prepare(
            `
            INSERT INTO cowork_sessions (
              id, title, claude_session_id, status, cwd, system_prompt, model_override,
              execution_mode, permission_preset, active_skill_ids, agent_id, pinned, pin_order,
              parent_session_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)
          `,
          )
          .run(
            options.id,
            title,
            options.childSessionKey,
            status,
            cwd,
            systemPrompt,
            modelOverride,
            executionMode,
            permissionPreset,
            JSON.stringify(activeSkillIds),
            options.agentId,
            options.parentSessionId,
            createdAt,
            now,
          );

        // The spawn task is the child's first user turn, but the gateway writes
        // it only after the child run starts, and a long run's history window
        // no longer reaches it. Seed it so the child session opens with its input.
        const task = options.task?.trim();
        if (task) {
          this.db
            .prepare(
              `
              INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
              VALUES (?, ?, 'user', ?, NULL, ?, 1)
            `,
            )
            .run(uuidv4(), options.id, task, createdAt);
        }
      }
    });

    const session = this.getSession(options.id, 0);
    if (!session) {
      throw new Error(`Subagent child session ${options.id} could not be loaded`);
    }
    return session;
  }

  private getNextAgentPinOrder(): number {
    const row = this.getOne<{ max_order: number | null }>(
      'SELECT MAX(pin_order) as max_order FROM agents WHERE pinned = 1',
    );
    return (row?.max_order ?? 0) + 1;
  }

  private getNextAgentSortOrder(): number {
    const row = this.getOne<{ max_order: number | null }>(
      'SELECT MAX(sort_order) as max_order FROM agents',
    );
    return (row?.max_order ?? 0) + 1;
  }

  // ─── User Plugins ───────────────────────────────────────────────────

  listUserPlugins(): UserInstalledPlugin[] {
    const rows = this.getAll<{
      plugin_id: string;
      source: string;
      spec: string;
      registry: string | null;
      version: string | null;
      enabled: number;
      installed_at: number;
      config: string | null;
    }>('SELECT * FROM user_plugins ORDER BY installed_at ASC');

    return rows.map(row => ({
      pluginId: row.plugin_id,
      source: row.source as PluginSource,
      spec: row.spec,
      registry: row.registry || undefined,
      version: row.version || undefined,
      enabled: Boolean(row.enabled),
      installedAt: row.installed_at,
      config: row.config ? JSON.parse(row.config) as Record<string, unknown> : undefined,
    }));
  }

  addUserPlugin(plugin: UserInstalledPlugin): void {
    this.db.prepare(
      `INSERT INTO user_plugins (plugin_id, source, spec, registry, version, enabled, installed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(plugin_id) DO UPDATE SET
         source = excluded.source,
         spec = excluded.spec,
         registry = excluded.registry,
         version = excluded.version,
         enabled = excluded.enabled,
         installed_at = excluded.installed_at`,
    ).run(
      plugin.pluginId,
      plugin.source,
      plugin.spec,
      plugin.registry || null,
      plugin.version || null,
      plugin.enabled ? 1 : 0,
      plugin.installedAt,
    );
  }

  removeUserPlugin(pluginId: string): void {
    this.db.prepare('DELETE FROM user_plugins WHERE plugin_id = ?').run(pluginId);
  }

  setUserPluginEnabled(pluginId: string, enabled: boolean): void {
    this.db.prepare('UPDATE user_plugins SET enabled = ? WHERE plugin_id = ?')
      .run(enabled ? 1 : 0, pluginId);
  }

  getUserPluginConfig(pluginId: string): Record<string, unknown> | null {
    const row = this.getOne<{ config: string | null }>(
      'SELECT config FROM user_plugins WHERE plugin_id = ?', [pluginId],
    );
    if (!row?.config) return null;
    try {
      return JSON.parse(row.config) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  setUserPluginConfig(pluginId: string, config: Record<string, unknown>): void {
    this.db.prepare('UPDATE user_plugins SET config = ? WHERE plugin_id = ?')
      .run(JSON.stringify(config), pluginId);
  }

  getUserPlugin(pluginId: string): UserInstalledPlugin | undefined {
    const row = this.getOne<{
      plugin_id: string;
      source: string;
      spec: string;
      registry: string | null;
      version: string | null;
      enabled: number;
      installed_at: number;
      config: string | null;
    }>('SELECT * FROM user_plugins WHERE plugin_id = ?', [pluginId]);

    if (!row) return undefined;
    return {
      pluginId: row.plugin_id,
      source: row.source as PluginSource,
      spec: row.spec,
      registry: row.registry || undefined,
      version: row.version || undefined,
      enabled: Boolean(row.enabled),
      installedAt: row.installed_at,
      config: row.config ? JSON.parse(row.config) as Record<string, unknown> : undefined,
    };
  }
}
