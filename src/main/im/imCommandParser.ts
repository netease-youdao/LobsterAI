import { DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import { ImSlashCommand } from '../../shared/im/commands';

export interface ParsedImSlashCommand {
  command: ImSlashCommand;
  /** Lowercased token typed by the user without leading '/' (e.g. 'clear', '模型'). */
  invokedName: string;
  /** Verbatim text after the command token (preserves leading whitespace). */
  rawArgs: string;
  /** Trimmed argument string. */
  args: string;
  /** Optional Telegram-style target bot username from '/cmd@botname'. */
  targetBot?: string;
}

export interface ParseImSlashCommandInput {
  text: string;
  commandText?: string;
  chatType?: 'direct' | 'group';
  addressed?: boolean;
  botUsername?: string;
  hasAttachments?: boolean;
}

const SLASH_TOKEN_RE = /^\/([A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9_.\-\u4e00-\u9fa5]*)(?:@([A-Za-z0-9_]+))?(?=$|\s)/;
const LEADING_QUOTE_LINE_RE = /^\[引用:[^\n]*\][ \t]*\r?\n+/;

const COMMAND_ALIAS_MAP = new Map<string, ImSlashCommand>([
  ['stop', ImSlashCommand.Stop],
  ['cancel', ImSlashCommand.Stop],
  ['abort', ImSlashCommand.Stop],
  ['停止', ImSlashCommand.Stop],
  ['中止', ImSlashCommand.Stop],
  ['取消', ImSlashCommand.Stop],

  ['new', ImSlashCommand.New],
  ['clear', ImSlashCommand.New],
  ['reset', ImSlashCommand.New],
  ['新建', ImSlashCommand.New],
  ['新会话', ImSlashCommand.New],
  ['清空', ImSlashCommand.New],
  ['重置', ImSlashCommand.New],

  ['model', ImSlashCommand.Model],
  ['models', ImSlashCommand.Model],
  ['模型', ImSlashCommand.Model],

  ['status', ImSlashCommand.Status],
  ['状态', ImSlashCommand.Status],

  ['help', ImSlashCommand.Help],
  ['commands', ImSlashCommand.Help],
  ['帮助', ImSlashCommand.Help],
  ['指令', ImSlashCommand.Help],
  ['命令', ImSlashCommand.Help],

  ['compact', ImSlashCommand.Compact],
  ['压缩', ImSlashCommand.Compact],

  ['permission', ImSlashCommand.Permission],
  ['perm', ImSlashCommand.Permission],
  ['mode', ImSlashCommand.Permission],
  ['权限', ImSlashCommand.Permission],
]);

const MODEL_RESET_ARGS = new Set(['default', 'reset', 'clear', '默认', '重置']);

const PERMISSION_PRESET_ALIASES = new Map<string, DshPermissionPreset>([
  [DshPermissionPreset.ReadOnly, DshPermissionPreset.ReadOnly],
  ['readonly', DshPermissionPreset.ReadOnly],
  ['read', DshPermissionPreset.ReadOnly],
  ['ro', DshPermissionPreset.ReadOnly],
  ['只读', DshPermissionPreset.ReadOnly],
  ['只读模式', DshPermissionPreset.ReadOnly],

  [DshPermissionPreset.WorkspaceWrite, DshPermissionPreset.WorkspaceWrite],
  ['workspace', DshPermissionPreset.WorkspaceWrite],
  ['default', DshPermissionPreset.WorkspaceWrite],
  ['write', DshPermissionPreset.WorkspaceWrite],
  ['工作区', DshPermissionPreset.WorkspaceWrite],
  ['工作区模式', DshPermissionPreset.WorkspaceWrite],
  ['默认', DshPermissionPreset.WorkspaceWrite],

  [DshPermissionPreset.FullAccess, DshPermissionPreset.FullAccess],
  ['full', DshPermissionPreset.FullAccess],
  ['full-access', DshPermissionPreset.FullAccess],
  ['fullaccess', DshPermissionPreset.FullAccess],
  ['auto', DshPermissionPreset.FullAccess],
  ['完全访问', DshPermissionPreset.FullAccess],
  ['完全模式', DshPermissionPreset.FullAccess],
  ['自动', DshPermissionPreset.FullAccess],
]);

function extractCommandCandidateText(input: Pick<ParseImSlashCommandInput, 'text' | 'commandText'>): string {
  if (typeof input.commandText === 'string') {
    return input.commandText.trimStart();
  }
  const trimmed = input.text.trimStart();
  const strippedQuote = trimmed.replace(LEADING_QUOTE_LINE_RE, '');
  return strippedQuote.trimStart();
}

export function parseImSlashCommand(input: ParseImSlashCommandInput): ParsedImSlashCommand | null {
  if (input.chatType === 'group' && input.addressed === false) {
    return null;
  }

  const candidate = extractCommandCandidateText(input);
  if (!candidate.startsWith('/')) {
    return null;
  }

  const match = SLASH_TOKEN_RE.exec(candidate);
  if (!match) {
    return null;
  }

  const invokedName = match[1].toLowerCase();
  const targetBot = match[2];
  if (targetBot) {
    const normalizedBot = input.botUsername?.trim().replace(/^@/, '').toLowerCase();
    if (normalizedBot && targetBot.toLowerCase() !== normalizedBot) {
      return null;
    }
  }

  const command = COMMAND_ALIAS_MAP.get(invokedName);
  if (!command) {
    return null;
  }

  const rawArgs = candidate.slice(match[0].length);
  const args = rawArgs.trim();

  // Only allow attachments alongside `/new <prompt>` so media messages with
  // bare control captions are not silently dropped.
  if (input.hasAttachments && !(command === ImSlashCommand.New && args.length > 0)) {
    return null;
  }

  return {
    command,
    invokedName,
    rawArgs,
    args,
    ...(targetBot ? { targetBot } : {}),
  };
}

export function isReadOnlyImSlashCommand(parsed: ParsedImSlashCommand): boolean {
  if (parsed.command === ImSlashCommand.Help || parsed.command === ImSlashCommand.Status) {
    return true;
  }
  if (parsed.command === ImSlashCommand.Model || parsed.command === ImSlashCommand.Permission) {
    return parsed.args.length === 0;
  }
  return false;
}

export function isModelResetArg(raw: string): boolean {
  return MODEL_RESET_ARGS.has(raw.trim().toLowerCase());
}

export function parsePermissionPresetArg(raw: string): DshPermissionPreset | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  return PERMISSION_PRESET_ALIASES.get(normalized) ?? null;
}
