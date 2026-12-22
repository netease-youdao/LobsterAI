import { AgentId } from '../../../shared/agent/constants';
import { SubagentRunStatusValue } from '../../../shared/cowork/constants';
import type { CoworkMessage } from '../../coworkStore';
import type { LobsterMemoryService } from '../../memory/lobsterMemoryService';
import type { SubagentRunWithParent } from '../../subagentRunStore';

const MAX_SUMMARY_CHARS = 240;
const MAX_TITLE_CHARS = 80;
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g;
const INLINE_CODE_BACKTICK_RE = /`/g;
const MARKDOWN_HEADING_PREFIX_RE = /^\s*#{1,6}\s+/gm;

export interface DelegatedDailyMemoryLineInput {
  callerAgentName: string;
  taskTitle: string;
  resultSummary?: string | null;
  timestamp?: number;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function normalizeInlineText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(FENCED_CODE_BLOCK_RE, ' ')
    .replace(MARKDOWN_HEADING_PREFIX_RE, '')
    .replace(INLINE_CODE_BACKTICK_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function extractDelegatedResultSummary(messages: readonly CoworkMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.type !== 'assistant') continue;
    if (msg.metadata?.isThinking) continue;
    const normalized = normalizeInlineText(msg.content || '');
    if (normalized) {
      return truncateText(normalized, MAX_SUMMARY_CHARS);
    }
  }
  return '';
}

export function formatDelegatedDailyMemoryLine(input: DelegatedDailyMemoryLineInput): string {
  const date = new Date(
    typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
      ? input.timestamp
      : Date.now(),
  );
  const hhmm = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
  const caller = truncateText(normalizeInlineText(input.callerAgentName) || AgentId.Main, 40);
  const title = truncateText(normalizeInlineText(input.taskTitle) || 'Delegated task', MAX_TITLE_CHARS);
  const summary = input.resultSummary ? truncateText(normalizeInlineText(input.resultSummary), MAX_SUMMARY_CHARS) : '';
  return summary
    ? `- [${hhmm}] [协作委派] 受「${caller}」委派完成「${title}」：${summary}`
    : `- [${hhmm}] [协作委派] 受「${caller}」委派完成「${title}」`;
}

export interface DshDelegatedMemoryRecorderDeps {
  memoryService: Pick<LobsterMemoryService, 'appendDailyNote'>;
  isMemoryEnabled: () => boolean;
  getAgentName: (agentId: string) => string;
  getRunWithParent: (runId: string) => SubagentRunWithParent | null;
  getSubTaskHistory: (parentSessionId: string, runId: string) => Promise<CoworkMessage[]>;
  markDailyMemoryRecorded: (runId: string) => boolean;
}

export class DshDelegatedMemoryRecorder {
  private readonly inFlight = new Set<string>();

  constructor(private readonly deps: DshDelegatedMemoryRecorderDeps) {}

  async recordIfEligible(parentSessionId: string, runId: string): Promise<boolean> {
    if (!this.deps.isMemoryEnabled()) return false;
    if (this.inFlight.has(runId)) return false;

    const run = this.deps.getRunWithParent(runId);
    if (!run || run.parentSessionId !== parentSessionId) return false;
    if (run.status !== SubagentRunStatusValue.Done) return false;

    const targetAgentId = run.agentId?.trim() || AgentId.Main;
    const rootAgentId = run.rootAgentId?.trim() || run.parentAgentId?.trim() || AgentId.Main;
    const callerAgentId = run.callerAgentId?.trim() || rootAgentId;

    // Only cross-agent specialist delegations are recorded into the target's daily memory.
    if (targetAgentId === rootAgentId || targetAgentId === callerAgentId) {
      return false;
    }

    this.inFlight.add(runId);
    try {
      let messages: CoworkMessage[] = [];
      try {
        messages = await this.deps.getSubTaskHistory(parentSessionId, runId);
      } catch (error) {
        console.warn('[DshDelegatedMemory] Could not fetch delegated history before daily memory write:', error);
      }

      if (!this.deps.isMemoryEnabled()) return false;

      // Atomically claim the run right before writing so concurrent/replayed settle events never duplicate lines.
      if (!this.deps.markDailyMemoryRecorded(runId)) {
        return false;
      }

      const taskTitle = run.label?.trim()
        || run.task?.split(/\r?\n/, 1)[0]?.trim()
        || run.parentTitle?.trim()
        || 'Delegated task';
      const callerAgentName = this.deps.getAgentName(callerAgentId);
      const resultSummary = extractDelegatedResultSummary(messages);
      const timestamp = run.endedAt ?? Date.now();
      const line = formatDelegatedDailyMemoryLine({
        callerAgentName,
        taskTitle,
        resultSummary,
        timestamp,
      });

      this.deps.memoryService.appendDailyNote(targetAgentId, line, new Date(timestamp));
      return true;
    } catch (error) {
      console.warn('[DshDelegatedMemory] Failed to append delegated run daily note:', error);
      return false;
    } finally {
      this.inFlight.delete(runId);
    }
  }
}
