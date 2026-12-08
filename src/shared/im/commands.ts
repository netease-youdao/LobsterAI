export const ImSlashCommand = {
  Stop: 'stop',
  New: 'new',
  Model: 'model',
  Status: 'status',
  Help: 'help',
  Compact: 'compact',
  Permission: 'permission',
} as const;
export type ImSlashCommand = typeof ImSlashCommand[keyof typeof ImSlashCommand];

export const IM_SLASH_COMMAND_ORDER: readonly ImSlashCommand[] = [
  ImSlashCommand.Stop,
  ImSlashCommand.New,
  ImSlashCommand.Model,
  ImSlashCommand.Status,
  ImSlashCommand.Compact,
  ImSlashCommand.Permission,
  ImSlashCommand.Help,
];

export const ImCommandAllowPolicy = {
  All: 'all',
  Admins: 'admins',
} as const;
export type ImCommandAllowPolicy = typeof ImCommandAllowPolicy[keyof typeof ImCommandAllowPolicy];

export const ImCommandReceiptStatus = {
  Pending: 'pending',
  Done: 'done',
} as const;
export type ImCommandReceiptStatus = typeof ImCommandReceiptStatus[keyof typeof ImCommandReceiptStatus];

export interface ImCommandInstancePolicyOverride {
  allow?: ImCommandAllowPolicy;
  admins?: string[];
}

export interface ImCommandPolicyConfig {
  /** 'all': allow all admitted senders; 'admins': restrict privileged commands to admins list. */
  allow: ImCommandAllowPolicy;
  /** Supports bare senderId (e.g. 'ou_xxx'), 'platform|senderId', or 'platform:instanceId|senderId'. */
  admins: string[];
  /** Optional per-instance overrides keyed by 'platform:instanceId' (e.g. 'feishu:default'). */
  perInstance?: Record<string, ImCommandInstancePolicyOverride>;
}

export const DEFAULT_IM_COMMAND_RECEIPT_RETENTION_MS = 7 * 86_400_000;
