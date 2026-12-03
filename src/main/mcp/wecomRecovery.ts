import type { WecomRecoveryState } from '../../shared/mcp/cliConnector';
import type { CoworkMessage } from '../coworkStore';
import type { SqliteStore } from '../sqliteStore';

interface StoredRecovery extends WecomRecoveryState {
  verifiedAt: number;
}

export function isWecomExpiryResult(content: string): boolean {
  // Shell pipelines may exit successfully and surround the API JSON with other output.
  if (!content.includes('853004')) return false;
  // Read top-level CLI response objects. Ignore quoted responses inside a message body.
  for (const match of content.matchAll(/^[ \t]*\{[^\r\n]*\}[ \t]*\r?$|^([ \t]*)\{[ \t]*\r?\n[\s\S]*?^\1\}[ \t]*\r?$/gm)) {
    try {
      const response: unknown = JSON.parse(match[0]);
      if (response && typeof response === 'object' && 'errcode' in response
        && Number(response.errcode) === 853004) return true;
    } catch { /* Shell output may interleave diagnostics with JSON. */ }
  }
  return false;
}

export function invokesWecomCli(command: string): boolean {
  return /(?:^|[\s/\\;"'(&|])(?:wecom-cli(?:\.exe)?(?=[\s"'])|npx(?:\.cmd)?["']?\s+(?:--?[^\s]+\s+)*["']?@wecom\/cli(?:@[\w.-]+)?(?=[\s"']))/i.test(command);
}

export class WecomRecoveryStore {
  constructor(
    private readonly getDb: () => SqliteStore,
    readonly scope: () => string,
    private readonly changed: () => void,
  ) {}

  private get key(): string { return 'wecom-auth-recovery:' + this.scope(); }

  private read(): StoredRecovery {
    return this.getDb().get<StoredRecovery>(this.key) ?? { expired: false, tasks: [], verifiedAt: 0 };
  }

  snapshot(): WecomRecoveryState {
    const { expired, tasks } = this.read();
    return { expired, tasks };
  }

  private save(state: StoredRecovery): void {
    this.getDb().set(this.key, state);
    this.changed();
  }

  observe(sessionId: string, message: CoworkMessage): void {
    if (message.type === 'user') {
      // A persisted follow-up supersedes the recovery action, including a manual follow-up.
      const state = this.read();
      if (!state.expired && message.timestamp >= state.verifiedAt && state.tasks.some(task => task.sessionId === sessionId)) {
        this.save({ ...state, tasks: state.tasks.filter(task => task.sessionId !== sessionId) });
      }
      return;
    }
    if (message.type !== 'tool_result' || !message.metadata?.toolUseId || !isWecomExpiryResult(message.content)) return;
    const call = this.getDb().getDatabase().prepare(`
      SELECT json_extract(metadata, '$.toolInput.command') AS command, created_at AS startedAt
      FROM cowork_messages WHERE session_id = ? AND type = 'tool_use'
        AND json_valid(metadata) AND json_extract(metadata, '$.toolUseId') = ?
        AND json_extract(metadata, '$.toolName') IN ('bash', 'shell', 'powershell')
      ORDER BY sequence DESC LIMIT 1
    `).get(sessionId, message.metadata.toolUseId) as { command: string; startedAt: number } | undefined;
    if (typeof call?.command !== 'string' || !invokesWecomCli(call.command)) return;
    const state = this.read();
    if (call.startedAt <= state.verifiedAt || state.tasks.some(task => task.failureId === message.id)) return;
    const tasks = state.tasks.filter(task => task.sessionId !== sessionId);
    tasks.push({ sessionId, failureId: message.id });
    this.save({ ...state, expired: true, tasks });
  }

  verified(): void {
    this.save({ ...this.read(), expired: false, verifiedAt: Date.now() });
  }
}
