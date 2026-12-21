export const RecoveryAction = {
  Status: 'status',
  VerifyRestore: 'verifyRestore',
  Restore: 'restore',
  Discard: 'discard',
  Safe: 'safe',
  Normal: 'normal',
} as const;
export type RecoveryAction = typeof RecoveryAction[keyof typeof RecoveryAction];

export const RecoveryPhase = {
  Pending: 'pending', Switching: 'switching', Applied: 'applied', Restored: 'restored', Stale: 'stale',
} as const;
export type RecoveryPhase = typeof RecoveryPhase[keyof typeof RecoveryPhase];

export const RestoreReason = { Auto: 'auto', Manual: 'manual' } as const;
export type RestoreReason = typeof RestoreReason[keyof typeof RestoreReason];

export const RecoveryError = { Busy: 'busy', Failed: 'failed' } as const;
export type RecoveryError = typeof RecoveryError[keyof typeof RecoveryError];

// Only report the outcome. Config contents, paths and parser errors stay local.
export const DshProfileRecoveryState = {
  Restored: 'restored',
  Defaults: 'defaults',
  BaseConfig: 'base-config',
  BasePlugin: 'base-plugin',
  BaseBlocked: 'base-blocked',
} as const;
export type DshProfileRecoveryState = typeof DshProfileRecoveryState[keyof typeof DshProfileRecoveryState];

export function isAutomaticBaseMode(state?: DshProfileRecoveryState): boolean {
  return state === DshProfileRecoveryState.BaseConfig || state === DshProfileRecoveryState.BasePlugin
    || state === DshProfileRecoveryState.BaseBlocked;
}

export const RECOVERABLE_PLUGINS: readonly string[] = [
  '@zseven-w/dsh-game-studio', '@zseven-w/dsh-openpencil',
];

export interface PluginRecoveryStatus {
  safe: boolean;
  id?: string;
  profileRecovery?: DshProfileRecoveryState;
  backupPath?: string;
  phase?: RecoveryPhase;
  name?: string;
  from?: string;
  to?: string;
  canRestore?: boolean;
  restoreReason?: RestoreReason;
  error?: RecoveryError;
}
