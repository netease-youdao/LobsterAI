import { CoworkSystemMessageKind } from '../../common/coworkSystemMessages';
import { DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import {
  ImCommandAllowPolicy,
  type ImCommandPolicyConfig,
  ImCommandReceiptStatus,
  ImSlashCommand,
} from '../../shared/im/commands';
import { ModelPresetId, modelPresetModelId } from '../../shared/modelPresets/constants';
import type { CoworkSession } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkContextUsage, CoworkRuntime } from '../libs/agentEngine/types';
import { isReadOnlyImSlashCommand, type ParsedImSlashCommand, parsePermissionPresetArg } from './imCommandParser';
import { buildImCommandReceiptKey, type ImCommandReceiptStorePort } from './imCommandReceiptStore';
import {
  createAndBindImSession,
  type ImConversationRouteEvent,
  type ImRouteCoworkStorePort,
  type ImRouteIMStorePort,
  inboundBot,
  type ResolvedImConversationRoute,
  resolveImConversationRoute,
} from './imConversationRoute';
import {
  formatImModelAmbiguousReply,
  formatImModelListReply,
  formatModelSourceLabel,
  type ImEffectiveModelInfo,
  type ImModelCatalogEntry,
  ImModelSelectionCache,
  ImModelSourceKind,
  matchImModelQuery,
} from './imModelCatalog';

export const ImStopOutcome = {
  StopRequested: 'stop-requested',
  StoppedPending: 'stopped-pending',
  StopUnavailable: 'stop-unavailable',
  NothingToStop: 'nothing-to-stop',
} as const;
export type ImStopOutcome = typeof ImStopOutcome[keyof typeof ImStopOutcome];

export interface ImCommandEvent extends ImConversationRouteEvent {
  text: string;
  commandText?: string;
  addressed?: boolean;
  botUsername?: string;
  messageId?: string;
}

export interface ImQueueSnapshot {
  hasActiveRun: boolean;
  activeSessionId: string | null;
  activeRequesterSenderId?: string;
  pendingCount: number;
  hasPendingApproval: boolean;
}

export interface ImQueueControlPort {
  getQueueSnapshot(queueKey: string): ImQueueSnapshot;
  stopQueue(queueKey: string, fallbackSessionId: string | null, instanceId: string): Promise<ImStopOutcome>;
}

export interface ImModelSwitchResult {
  displayLabel?: string;
  appliesNextTurn?: boolean;
}

export interface ImCommandExecutionContext {
  sourceId: string;
  canResumeClaim?: () => boolean;
}

export interface ImCommandRouterDeps {
  coworkStore: ImRouteCoworkStorePort;
  imStore: ImRouteIMStorePort;
  runtime: Partial<Pick<CoworkRuntime, 'stopSession' | 'isSessionActive' | 'compactContext' | 'getContextUsage' | 'resetSessionContext'>>;
  sendReply: (params: {
    platform: string;
    instanceId: string;
    chatId: string;
    text: string;
    replyContext?: Record<string, unknown>;
  }) => Promise<boolean>;
  getDefaultCwd: (agentId?: string) => string;
  getWeixinOwnerUserId?: (instanceId: string) => string | undefined;
  notifySessionsChanged?: (sessionId: string) => void;
  receiptStore?: ImCommandReceiptStorePort;
  getAgentName?: (agentId: string) => string | undefined;
  listAvailableModels?: () => Promise<ImModelCatalogEntry[]> | ImModelCatalogEntry[];
  resolveEffectiveModel?: (
    session: CoworkSession | null,
    agentId: string,
  ) => Promise<ImEffectiveModelInfo | null> | ImEffectiveModelInfo | null;
  applyModelSelection?: (
    sessionId: string,
    entry: ImModelCatalogEntry,
    context: ImCommandExecutionContext,
  ) => Promise<ImModelSwitchResult | void>;
  resetModelToDefault?: (
    sessionId: string,
    context: ImCommandExecutionContext,
  ) => Promise<void>;
  getPermissionPreset?: (sessionId?: string) => DshPermissionPreset;
  setPermissionPreset?: (
    preset: DshPermissionPreset,
    sessionId: string,
    context: ImCommandExecutionContext,
  ) => Promise<void> | void;
  now?: () => number;
  modelCacheTtlMs?: number;
}

export interface ExecuteNewSessionResult<TEvent extends ImCommandEvent> {
  sessionId: string | null;
  followupEvent?: TEvent;
}

interface CommandActionResult<TEvent extends ImCommandEvent = ImCommandEvent> {
  replyText: string;
  sessionId?: string | null;
  followupEvent?: TEvent;
}

export function resolveEffectiveCommandPolicy(
  policy: ImCommandPolicyConfig | undefined,
  platform: string,
  instanceId: string,
): { allow: ImCommandAllowPolicy; admins: string[] } {
  const globalAllow = policy?.allow === ImCommandAllowPolicy.Admins
    ? ImCommandAllowPolicy.Admins
    : ImCommandAllowPolicy.All;
  const globalAdmins = Array.isArray(policy?.admins) ? policy.admins : [];
  const instanceKey = `${platform.trim().toLowerCase()}:${instanceId.trim() || 'default'}`;
  const override = policy?.perInstance?.[instanceKey];
  if (!override) {
    return { allow: globalAllow, admins: globalAdmins };
  }
  return {
    allow: override.allow ?? globalAllow,
    admins: Array.isArray(override.admins) ? override.admins : globalAdmins,
  };
}

export function isSenderInAdminList(
  admins: readonly string[],
  platform: string,
  instanceId: string,
  senderId: string | undefined,
): boolean {
  const normalizedSender = senderId?.trim();
  if (!normalizedSender) return false;
  const normalizedPlatform = platform.trim().toLowerCase();
  const normalizedInstance = instanceId.trim() || 'default';
  const platformKey = `${normalizedPlatform}|${normalizedSender}`;
  const instanceKey = `${normalizedPlatform}:${normalizedInstance}|${normalizedSender}`;
  for (const raw of admins) {
    const entry = typeof raw === 'string' ? raw.trim() : '';
    if (!entry) continue;
    if (entry === normalizedSender || entry === platformKey || entry === instanceKey) {
      return true;
    }
  }
  return false;
}

export function formatPermissionPresetLabel(preset: DshPermissionPreset): string {
  switch (preset) {
    case DshPermissionPreset.ReadOnly:
      return t('imCommandPermissionLabelReadOnly');
    case DshPermissionPreset.FullAccess:
      return t('imCommandPermissionLabelFullAccess');
    case DshPermissionPreset.WorkspaceWrite:
    default:
      return t('imCommandPermissionLabelWorkspaceWrite');
  }
}

export function formatRelativeAge(timestampMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return t('imCommandAgeSeconds', { count: diffSec });
  if (diffSec < 3600) return t('imCommandAgeMinutes', { count: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t('imCommandAgeHours', { count: Math.floor(diffSec / 3600) });
  return t('imCommandAgeDays', { count: Math.floor(diffSec / 86400) });
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(tokens));
}

function formatContextUsageLine(usage: CoworkContextUsage | null): string | null {
  if (!usage) return null;
  if (
    typeof usage.usedTokens === 'number'
    && Number.isFinite(usage.usedTokens)
    && typeof usage.contextTokens === 'number'
    && Number.isFinite(usage.contextTokens)
    && usage.contextTokens > 0
  ) {
    const percent = typeof usage.percent === 'number' && Number.isFinite(usage.percent)
      ? Math.round(usage.percent)
      : Math.round((usage.usedTokens / usage.contextTokens) * 100);
    return `${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.contextTokens)} (${percent}%)`;
  }
  if (typeof usage.percent === 'number' && Number.isFinite(usage.percent)) {
    return `${Math.round(usage.percent)}%`;
  }
  return null;
}

function formatFallbackSessionModel(session: CoworkSession): string {
  if (session.modelPresetId === ModelPresetId.Balanced) {
    return `${t('imCommandModelPresetBalanced')} (${modelPresetModelId(ModelPresetId.Balanced)})`;
  }
  if (session.modelPresetId === ModelPresetId.Ultimate) {
    return `${t('imCommandModelPresetUltimate')} (${modelPresetModelId(ModelPresetId.Ultimate)})`;
  }
  return session.modelOverride?.trim() || '';
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  const text = String(error ?? '').trim();
  return text || 'Unknown error';
}

export class ImCommandRouter {
  private readonly deps: ImCommandRouterDeps;
  private readonly now: () => number;
  private readonly modelCache: ImModelSelectionCache;
  private readonly inFlightReceipts = new Map<string, Promise<unknown>>();

  constructor(deps: ImCommandRouterDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.modelCache = new ImModelSelectionCache(deps.modelCacheTtlMs);
  }

  isCommandAuthorized(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
    activeRequesterSenderId?: string,
  ): boolean {
    if (isReadOnlyImSlashCommand(parsed)) {
      return true;
    }
    const platform = event.platform.trim().toLowerCase();
    const instanceId = inboundBot(event);
    const policy = this.deps.imStore.getIMSettings?.()?.commandPolicy;
    const effective = resolveEffectiveCommandPolicy(policy, platform, instanceId);
    if (effective.allow !== ImCommandAllowPolicy.Admins) {
      return true;
    }
    if (isSenderInAdminList(effective.admins, platform, instanceId, event.senderId)) {
      return true;
    }
    if (
      parsed.command === ImSlashCommand.Stop
      && activeRequesterSenderId?.trim()
      && event.senderId?.trim() === activeRequesterSenderId.trim()
    ) {
      return true;
    }
    return false;
  }

  /**
   * Synchronously checks whether an incoming command message already has a
   * persisted receipt (completed or crashed mid-flight). If a `pending`
   * receipt is found from an interrupted process, transitions it to `done`
   * with the interrupted notice so the command is never re-executed.
   * Returns `{ replyText }` when a replay receipt matched, or `null` otherwise.
   */
  consumeSyncReplayReceipt(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
  ): { replyText: string } | null {
    const receiptKey = this.buildReceiptKey(event);
    if (!receiptKey || !this.deps.receiptStore) {
      return null;
    }
    const existing = this.deps.receiptStore.get(receiptKey);
    if (!existing) {
      return null;
    }
    if (existing.status === ImCommandReceiptStatus.Done) {
      return { replyText: existing.replyText };
    }
    const interruptedText = t('imCommandInterrupted');
    this.deps.receiptStore.markDone(receiptKey, parsed.command, interruptedText, existing.sessionId, this.now());
    return { replyText: interruptedText };
  }

  async sendReplyText(event: ImCommandEvent, text: string): Promise<void> {
    if (!text) return;
    await this.reply(event, text);
  }

  async sendPermissionDenied(event: ImCommandEvent): Promise<void> {
    await this.reply(event, t('imCommandPermissionDenied'));
  }

  async handleImmediate(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<void> {
    const snapshot = queueControl.getQueueSnapshot(queueKey);
    if (!this.isCommandAuthorized(event, parsed, snapshot.activeRequesterSenderId)) {
      await this.sendPermissionDenied(event);
      return;
    }

    await this.runWithReceipt(event, parsed, async () => {
      switch (parsed.command) {
        case ImSlashCommand.Help:
          return { replyText: this.buildHelpReply() };
        case ImSlashCommand.Stop:
          return this.handleStop(event, queueKey, queueControl);
        case ImSlashCommand.Status:
          return this.handleStatus(event, queueKey, queueControl);
        case ImSlashCommand.Model:
          return this.handleModel(event, parsed, queueKey, queueControl);
        case ImSlashCommand.Compact:
          return this.handleCompact(event, queueKey, queueControl);
        case ImSlashCommand.Permission:
          return this.handlePermission(event, parsed, queueKey, queueControl);
        case ImSlashCommand.New:
          return this.resetSessionInPlace(event, parsed);
      }
    });
  }

  async declineNewSession(event: ImCommandEvent, parsed: ParsedImSlashCommand, sessionId: string | null): Promise<void> {
    await this.runWithReceipt(event, parsed, async () => ({ replyText: t('imReplyPreviousRunPending'), sessionId }));
  }

  async executeNewSession<TEvent extends ImCommandEvent>(
    event: TEvent,
    parsed: ParsedImSlashCommand,
    onReset?: (sessionId: string | null, followup?: TEvent) => void,
  ): Promise<ExecuteNewSessionResult<TEvent>> {
    if (!this.isCommandAuthorized(event, parsed)) {
      await this.sendPermissionDenied(event);
      return { sessionId: null };
    }

    const result = await this.runWithReceipt<TEvent>(event, parsed,
      () => this.resetSessionInPlace(event, parsed), onReset);
    return {
      sessionId: result?.sessionId ?? null,
      ...(result?.followupEvent ? { followupEvent: result.followupEvent } : {}),
    };
  }

  private buildReceiptKey(event: ImCommandEvent): string | null {
    const messageId = event.messageId?.trim();
    if (!messageId) return null;
    return buildImCommandReceiptKey(event.platform, inboundBot(event), messageId);
  }

  private async runWithReceipt<TEvent extends ImCommandEvent>(
    event: TEvent,
    parsed: ParsedImSlashCommand,
    action: () => Promise<CommandActionResult<TEvent>>,
    onReset?: (sessionId: string | null, followup?: TEvent) => void,
  ): Promise<CommandActionResult<TEvent> | null> {
    const receiptKey = this.buildReceiptKey(event);
    const execute = async (): Promise<CommandActionResult<TEvent> | null> => {
      const store = this.deps.receiptStore;
      const sideEffecting = !isReadOnlyImSlashCommand(parsed);

      if (receiptKey && store) {
        const existing = store.get(receiptKey);
        if (existing) {
          if (existing.status === ImCommandReceiptStatus.Done) {
            if (existing.replyText) {
              await this.reply(event, existing.replyText);
            }
            return null;
          }
          const interruptedText = t('imCommandInterrupted');
          store.markDone(receiptKey, parsed.command, interruptedText, existing.sessionId, this.now());
          await this.reply(event, interruptedText);
          return null;
        }
        if (sideEffecting) {
          store.markPending(receiptKey, parsed.command, null, this.now());
        }
      }

      const result = await action();

      // Commit the first prompt with its reset receipt before sending the
      // notification. The process can exit while the platform is replying.
      const commit = () => {
        onReset?.(result.sessionId ?? null, result.followupEvent);
        if (receiptKey && store) {
          store.markDone(receiptKey, parsed.command, result.replyText, result.sessionId ?? null, this.now());
        }
      };
      if (onReset && this.deps.coworkStore.runSessionTransaction) this.deps.coworkStore.runSessionTransaction(commit);
      else commit();

      if (result.replyText) {
        await this.reply(event, result.replyText);
      }

      return result;
    };

    if (!receiptKey) {
      return execute();
    }

    const previous = this.inFlightReceipts.get(receiptKey);
    const current = (previous ? previous.catch((): void => undefined) : Promise.resolve()).then(execute);
    const tracked = current.finally(() => {
      if (this.inFlightReceipts.get(receiptKey) === tracked) {
        this.inFlightReceipts.delete(receiptKey);
      }
    });
    this.inFlightReceipts.set(receiptKey, tracked);
    return tracked;
  }

  private async reply(event: ImCommandEvent, text: string): Promise<void> {
    await this.deps.sendReply({
      platform: event.platform.trim().toLowerCase(),
      instanceId: inboundBot(event),
      chatId: event.chatId.trim(),
      text,
      replyContext: event.replyContext,
    });
  }

  private resolveRoute(event: ImCommandEvent): ResolvedImConversationRoute | null {
    return resolveImConversationRoute(event, {
      coworkStore: this.deps.coworkStore,
      imStore: this.deps.imStore,
      getDefaultCwd: this.deps.getDefaultCwd,
      getWeixinOwnerUserId: this.deps.getWeixinOwnerUserId,
    });
  }

  private buildCommandExecutionContext(
    route: ResolvedImConversationRoute,
    sessionId: string,
  ): ImCommandExecutionContext {
    return {
      sourceId: route.sourceId,
      ...(route.canResumeClaim ? { canResumeClaim: route.canResumeClaim.bind(null, sessionId) } : {}),
    };
  }

  private buildHelpReply(): string {
    return [
      t('imCommandHelpTitle'),
      t('imCommandHelpStop'),
      t('imCommandHelpNew'),
      t('imCommandHelpModel'),
      t('imCommandHelpStatus'),
      t('imCommandHelpCompact'),
      t('imCommandHelpPermission'),
      t('imCommandHelpGoal'),
      t('imCommandHelpHelp'),
    ].join('\n');
  }

  private async handleStop(
    event: ImCommandEvent,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<CommandActionResult> {
    const route = this.resolveRoute(event);
    const outcome = await queueControl.stopQueue(queueKey, route?.existingSession?.id ?? null, inboundBot(event));
    let replyText: string;
    switch (outcome) {
      case ImStopOutcome.StopRequested:
        replyText = t('imCommandStopRequested');
        break;
      case ImStopOutcome.StoppedPending:
        replyText = t('imReplyStopped');
        break;
      case ImStopOutcome.StopUnavailable:
        replyText = t('imCommandStopUnavailable');
        break;
      case ImStopOutcome.NothingToStop:
        replyText = t('imCommandNothingToStop');
        break;
    }
    return { replyText, sessionId: route?.existingSession?.id ?? null };
  }

  private async resetSessionInPlace<TEvent extends ImCommandEvent>(
    event: TEvent,
    parsed: ParsedImSlashCommand,
  ): Promise<CommandActionResult<TEvent>> {
    const route = this.resolveRoute(event);
    if (!route) {
      return { replyText: t('imCommandRouteUnavailable'), sessionId: null };
    }
    if (route.restored && !parsed.args) return { replyText: t('imCommandStatusRestored'), sessionId: null };
    const existingSession = route.existingSession;
    if (existingSession) {
      // A cold stop has no in-memory queue. Rotating the native session now
      // would retire the only transcript that can prove the prior outcome.
      if (this.deps.coworkStore.remote?.activeDecisionRun(existingSession.id)
        || this.deps.runtime.isSessionActive?.(existingSession.id)) {
        return { replyText: t('imReplyPreviousRunPending'), sessionId: existingSession.id };
      }
      if (typeof this.deps.runtime.resetSessionContext === 'function') {
        await this.deps.runtime.resetSessionContext(existingSession.id);
      } else {
        this.deps.coworkStore.updateSession(
          existingSession.id,
          { claudeSessionId: null, goal: null },
          { touchUpdatedAt: true },
        );
        this.deps.coworkStore.addMessage?.(existingSession.id, {
          type: 'system',
          content: '',
          metadata: { kind: CoworkSystemMessageKind.SessionReset },
        });
      }
      if (!route.ordinaryGroup) {
        this.deps.imStore.updateSessionLastActive(route.storedChatId, route.storedPlatform, route.agentId);
      }
      this.deps.notifySessionsChanged?.(existingSession.id);
    }

    const refreshedSession = existingSession
      ? (this.deps.coworkStore.getSession(existingSession.id) ?? existingSession)
      : null;
    const hasInheritedModel = Boolean(refreshedSession?.modelOverride?.trim() || refreshedSession?.modelPresetId);
    let replyText: string;
    if (refreshedSession && hasInheritedModel) {
      const effective = await this.safeResolveEffectiveModel(refreshedSession, route.agentId);
      const modelLabel = effective?.label || effective?.ref || formatFallbackSessionModel(refreshedSession);
      replyText = modelLabel
        ? t('imCommandNewSessionCreatedWithModel', { model: modelLabel })
        : t('imCommandNewSessionCreated');
    } else {
      replyText = t('imCommandNewSessionCreated');
    }

    console.log(
      `[ImCommandRouter] Reset IM session context in-place platform=${route.platform} instance=${route.instanceId} session=${existingSession?.id ?? 'none'} model=${refreshedSession?.modelOverride || 'default'}`,
    );

    const followupEvent: TEvent | undefined = parsed.args
      ? {
          ...event,
          text: parsed.args,
          commandText: undefined,
          messageId: undefined,
        }
      : undefined;

    return {
      replyText,
      sessionId: existingSession?.id ?? null,
      ...(followupEvent ? { followupEvent } : {}),
    };
  }

  private async handleStatus(
    event: ImCommandEvent,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<CommandActionResult> {
    const route = this.resolveRoute(event);
    if (!route) return { replyText: t('imCommandRouteUnavailable'), sessionId: null };
    const { existingSession: session, agentId } = route;
    const snapshot = queueControl.getQueueSnapshot(queueKey);
    const isRuntimeActive = Boolean(session && this.deps.runtime.isSessionActive?.(session.id));

    const stateLabel = snapshot.hasPendingApproval
      ? t('imCommandStatusStateAwaitingApproval')
      : snapshot.hasActiveRun || isRuntimeActive
        ? t('imCommandStatusStateRunning')
        : t('imCommandStatusStateIdle');

    const [effectiveModel, usage] = await Promise.all([
      this.safeResolveEffectiveModel(session, agentId),
      session && this.deps.runtime.getContextUsage
        ? this.deps.runtime.getContextUsage(session.id).catch((): null => null)
        : Promise.resolve(null),
    ]);

    const sep = t('imCommandStatusColon');
    const lines: string[] = [];

    const sessionValue = session
      ? `${session.title} (${session.id.slice(0, 8)})`
      : route.restored ? t('imCommandStatusRestored') : t('imCommandStatusNoSessionValue');
    lines.push(`${t('imCommandStatusSession')}${sep}${sessionValue}`);

    const agentName = this.deps.getAgentName?.(agentId)?.trim();
    const agentValue = agentName && agentName !== agentId ? `${agentName} (${agentId})` : agentId;
    lines.push(`${t('imCommandStatusAgent')}${sep}${agentValue}`);

    if (effectiveModel?.ref) {
      const sourceLabel = formatModelSourceLabel(effectiveModel.source);
      const display = effectiveModel.label || effectiveModel.ref;
      const suffix = effectiveModel.thinkingLevel
        ? `${sourceLabel}, ${effectiveModel.thinkingLevel}`
        : sourceLabel;
      lines.push(`${t('imCommandStatusModel')}${sep}${display} (${suffix})`);
    } else if (session?.modelOverride?.trim() || session?.modelPresetId) {
      lines.push(
        `${t('imCommandStatusModel')}${sep}${formatFallbackSessionModel(session)} (${formatModelSourceLabel(ImModelSourceKind.Session)})`,
      );
    }

    const permissionPreset = this.deps.getPermissionPreset
      ? this.deps.getPermissionPreset(session?.id)
      : session?.permissionPreset;
    if (permissionPreset) {
      lines.push(`${t('imCommandStatusPermission')}${sep}${formatPermissionPresetLabel(permissionPreset)}`);
    }

    lines.push(`${t('imCommandStatusState')}${sep}${stateLabel}`);

    if (snapshot.pendingCount > 0) {
      lines.push(`${t('imCommandStatusQueued')}${sep}${snapshot.pendingCount}`);
    }

    const contextLine = formatContextUsageLine(usage);
    if (contextLine) {
      lines.push(`${t('imCommandStatusContext')}${sep}${contextLine}`);
    }

    if (session?.updatedAt) {
      lines.push(`${t('imCommandStatusActivity')}${sep}${formatRelativeAge(session.updatedAt, this.now())}`);
    }

    return { replyText: lines.join('\n'), sessionId: session?.id ?? null };
  }

  private async handleModel(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<CommandActionResult> {
    const route = this.resolveRoute(event);
    if (!route) return { replyText: t('imCommandRouteUnavailable'), sessionId: null };
    if (route.restored && parsed.args) return { replyText: t('imCommandStatusRestored'), sessionId: null };
    const { existingSession: session, agentId } = route;
    const snapshot = queueControl.getQueueSnapshot(queueKey);
    const isBusy = Boolean(snapshot.hasActiveRun || (session && this.deps.runtime.isSessionActive?.(session.id)));

    if (!parsed.args) {
      const [current, catalog] = await Promise.all([
        this.safeResolveEffectiveModel(session, agentId),
        this.safeListAvailableModels(),
      ]);
      const { text, displayed } = formatImModelListReply(current, catalog);
      if (displayed.length > 0) {
        this.modelCache.set(queueKey, displayed, this.now());
      }
      return { replyText: text, sessionId: session?.id ?? null };
    }

    const catalog = await this.safeListAvailableModels();
    const cached = this.modelCache.get(queueKey, this.now());
    const match = matchImModelQuery(parsed.args, catalog, cached);

    if (match.kind === 'reset') {
      if (session) {
        if (!this.deps.resetModelToDefault) {
          return {
            replyText: t('imCommandModelSwitchFailed', { error: 'Model reset is unavailable' }),
            sessionId: session.id,
          };
        }
        try {
          await this.deps.resetModelToDefault(session.id, this.buildCommandExecutionContext(route, session.id));
        } catch (error) {
          return {
            replyText: t('imCommandModelSwitchFailed', { error: formatErrorMessage(error) }),
            sessionId: session.id,
          };
        }
      }
      const updatedSession = session ? this.deps.coworkStore.getSession(session.id) : null;
      const effective = await this.safeResolveEffectiveModel(updatedSession, agentId);
      const modelLabel = effective?.label || effective?.ref || t('imCommandModelSourceDefault');
      return {
        replyText: isBusy
          ? t('imCommandModelResetDefaultNextTurn', { model: modelLabel })
          : t('imCommandModelResetDefault', { model: modelLabel }),
        sessionId: session?.id ?? null,
      };
    }

    if (match.kind === 'out-of-range') {
      return {
        replyText: t('imCommandModelIndexOutOfRange', { index: match.index, max: match.max }),
        sessionId: session?.id ?? null,
      };
    }

    if (match.kind === 'not-found') {
      return {
        replyText: t('imCommandModelNotFound', { query: match.query }),
        sessionId: session?.id ?? null,
      };
    }

    if (match.kind === 'ambiguous') {
      const { text, displayed } = formatImModelAmbiguousReply(match.matches);
      if (displayed.length > 0) {
        this.modelCache.set(queueKey, displayed, this.now());
      }
      return { replyText: text, sessionId: session?.id ?? null };
    }

    if (!this.deps.applyModelSelection) {
      return {
        replyText: t('imCommandModelSwitchFailed', { error: 'Model switching is unavailable' }),
        sessionId: session?.id ?? null,
      };
    }

    const targetSession = session ?? createAndBindImSession(route, {
      coworkStore: this.deps.coworkStore,
      imStore: this.deps.imStore,
      notifySessionsChanged: this.deps.notifySessionsChanged,
    });

    try {
      const result = await this.deps.applyModelSelection(
        targetSession.id,
        match.entry,
        this.buildCommandExecutionContext(route, targetSession.id),
      );
      const switchedLabel = (result ? result.displayLabel : undefined) || match.entry.label || match.entry.ref;
      const appliesNextTurn = result && result.appliesNextTurn !== undefined ? result.appliesNextTurn : isBusy;
      return {
        replyText: appliesNextTurn
          ? t('imCommandModelSwitchedNextTurn', { model: switchedLabel })
          : t('imCommandModelSwitched', { model: switchedLabel }),
        sessionId: targetSession.id,
      };
    } catch (error) {
      return {
        replyText: t('imCommandModelSwitchFailed', { error: formatErrorMessage(error) }),
        sessionId: targetSession.id,
      };
    }
  }

  private async handleCompact(
    event: ImCommandEvent,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<CommandActionResult> {
    const route = this.resolveRoute(event);
    if (!route) return { replyText: t('imCommandRouteUnavailable'), sessionId: null };
    if (route.restored) return { replyText: t('imCommandStatusRestored'), sessionId: null };
    const session = route.existingSession;
    if (!session) {
      return { replyText: t('imCommandNoSession'), sessionId: null };
    }
    const snapshot = queueControl.getQueueSnapshot(queueKey);
    if (snapshot.hasActiveRun || this.deps.runtime.isSessionActive?.(session.id)) {
      return { replyText: t('imCommandCompactBusy'), sessionId: session.id };
    }
    if (!this.deps.runtime.compactContext) {
      return { replyText: t('imCommandCompactUnavailable'), sessionId: session.id };
    }
    try {
      const result = await this.deps.runtime.compactContext(session.id);
      if (result.compacted) {
        this.deps.notifySessionsChanged?.(session.id);
        const percent = result.usage?.percent;
        const replyText = typeof percent === 'number' && Number.isFinite(percent)
          ? t('imCommandCompactDoneWithUsage', { percent: Math.round(percent) })
          : t('imCommandCompactDone');
        return { replyText, sessionId: session.id };
      }
      const reason = result.reason?.trim() || '';
      if (!reason || /no active dsh history|no compactable history/i.test(reason)) {
        return { replyText: t('imCommandCompactNoHistory'), sessionId: session.id };
      }
      if (/command is unavailable/i.test(reason)) {
        return { replyText: t('imCommandCompactUnavailable'), sessionId: session.id };
      }
      return { replyText: t('imCommandCompactSkipped', { reason }), sessionId: session.id };
    } catch (error) {
      return {
        replyText: t('imCommandCompactFailed', { error: formatErrorMessage(error) }),
        sessionId: session.id,
      };
    }
  }

  private async handlePermission(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
    queueKey: string,
    queueControl: ImQueueControlPort,
  ): Promise<CommandActionResult> {
    const route = this.resolveRoute(event);
    if (!route) return { replyText: t('imCommandRouteUnavailable'), sessionId: null };
    if (route.restored && parsed.args) return { replyText: t('imCommandStatusRestored'), sessionId: null };
    const session = route.existingSession;

    if (!parsed.args) {
      const current = this.deps.getPermissionPreset
        ? this.deps.getPermissionPreset(session?.id)
        : (session?.permissionPreset ?? DshPermissionPreset.WorkspaceWrite);
      const replyText = [
        t('imCommandPermissionCurrent', { current: formatPermissionPresetLabel(current) }),
        '',
        t('imCommandPermissionListHeader'),
        `- ${t('imCommandPermissionOptionReadOnly')}`,
        `- ${t('imCommandPermissionOptionWorkspaceWrite')}`,
        `- ${t('imCommandPermissionOptionFullAccess')}`,
        '',
        t('imCommandPermissionHint'),
      ].join('\n');
      return { replyText, sessionId: session?.id ?? null };
    }

    const preset = parsePermissionPresetArg(parsed.args);
    if (!preset) {
      return {
        replyText: t('imCommandPermissionInvalid', { value: parsed.args }),
        sessionId: session?.id ?? null,
      };
    }

    if (!this.deps.setPermissionPreset) {
      return {
        replyText: t('imCommandPermissionUnavailable'),
        sessionId: session?.id ?? null,
      };
    }

    const targetSession = session ?? createAndBindImSession(route, {
      coworkStore: this.deps.coworkStore,
      imStore: this.deps.imStore,
      notifySessionsChanged: this.deps.notifySessionsChanged,
    });

    const snapshot = queueControl.getQueueSnapshot(queueKey);
    const isBusy = Boolean(snapshot.hasActiveRun || this.deps.runtime.isSessionActive?.(targetSession.id));

    try {
      await this.deps.setPermissionPreset(
        preset,
        targetSession.id,
        this.buildCommandExecutionContext(route, targetSession.id),
      );
      this.deps.notifySessionsChanged?.(targetSession.id);
      const label = formatPermissionPresetLabel(preset);
      return {
        replyText: isBusy
          ? t('imCommandPermissionSwitchedNextTurn', { preset: label })
          : t('imCommandPermissionSwitched', { preset: label }),
        sessionId: targetSession.id,
      };
    } catch (error) {
      return {
        replyText: t('imCommandPermissionFailed', { error: formatErrorMessage(error) }),
        sessionId: targetSession.id,
      };
    }
  }

  private async safeListAvailableModels(): Promise<ImModelCatalogEntry[]> {
    if (!this.deps.listAvailableModels) return [];
    try {
      return await this.deps.listAvailableModels();
    } catch (error) {
      console.warn('[ImCommandRouter] Failed to list available models:', error);
      return [];
    }
  }

  async safeResolveEffectiveModel(
    session: CoworkSession | null,
    agentId: string,
  ): Promise<ImEffectiveModelInfo | null> {
    if (this.deps.resolveEffectiveModel) {
      try {
        return await this.deps.resolveEffectiveModel(session, agentId);
      } catch (error) {
        console.warn('[ImCommandRouter] Failed to resolve effective model:', error);
      }
    }
    const fallback = session ? formatFallbackSessionModel(session) : '';
    if (fallback) {
      return {
        ref: session?.modelOverride?.trim() || fallback,
        label: fallback,
        source: ImModelSourceKind.Session,
        ...(session?.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
      };
    }
    return null;
  }
}
