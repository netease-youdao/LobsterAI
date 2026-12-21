import {
  type CoworkGoal,
  CoworkGoalActionKind,
  type CoworkGoalActionRequest,
  type CoworkGoalActionResult,
  CoworkGoalActivation,
  type CoworkGoalCommandResult,
  CoworkGoalErrorCode,
  type CoworkGoalRef,
  CoworkGoalStatus,
  isCoworkGoalActivation,
} from '../../../shared/cowork/goal';
import {
  GoalCommandKind,
  type TranslatedGoalCommand,
  translateGoalCommandToDsh,
} from '../../../shared/cowork/goalCommand';
import {
  type DshCommandSubmitAttachment,
  type DshTypertClient,
} from '../dsh/dshTypertClient';

export const DshGoalOperation = {
  Create: 'create',
  Edit: 'edit',
  Pause: 'pause',
  Resume: 'resume',
  Complete: 'complete',
  Block: 'block',
  Clear: 'clear',
} as const;

export type DshGoalOperation = typeof DshGoalOperation[keyof typeof DshGoalOperation];

export interface GoalTurnHandle {
  currentGoal: CoworkGoal | null;
  goalArmed: boolean;
  waitingForNextGoalRound: boolean;
  streamTask: Promise<void>;
  abort: (reason: unknown) => void;
}

export interface EnsureGoalSessionResult {
  dshSessionId: string;
  existingDshSessionId: string | null;
  boundFreshSession: boolean;
  lazyBridgePrefix: string;
  hadPriorCancel: boolean;
  agentId: string;
  storedGoal: CoworkGoal | null;
}

export interface DshGoalControllerHost {
  ensureReadyClient: () => Promise<DshTypertClient>;
  assertLocalWriteAllowed: (agentId: string) => void;
  assertNotPendingStop: (sessionId: string) => void;
  getStoredGoal: (sessionId: string) => CoworkGoal | null;
  ensureGoalSession: (sessionId: string, checkAccess?: () => void) => Promise<EnsureGoalSessionResult>;
  isLiveDshSession: (dshSessionId: string) => boolean;
  safeGetSessionProjections: (client: DshTypertClient, dshSessionId: string) => Promise<Record<string, unknown> | null>;
  prepareGoalContext: (params: {
    client: DshTypertClient;
    sessionId: string;
    dshSessionId: string;
    agentId: string;
    label: string;
    lazyBridgePrefix: string;
    fullBind: boolean;
    enableTools: boolean;
    checkAccess?: () => void;
  }) => Promise<{ traceId: string; provider?: string; model?: string }>;
  getActiveTurn: (sessionId: string) => GoalTurnHandle | undefined;
  startGoalTurn: (params: {
    client: DshTypertClient;
    sessionId: string;
    dshSessionId: string;
    traceId: string;
    hadPriorCancel: boolean;
    currentGoal: CoworkGoal | null;
    provider?: string;
    model?: string;
    confirmationMode: 'modal' | 'text';
    autoApprove: boolean;
    requestId?: string;
    userMessageId?: string;
    checkAccess?: () => void;
  }) => GoalTurnHandle;
  failGoalTurn: (sessionId: string, turn: GoalTurnHandle, error: unknown, checkAccess?: () => void) => void;
  persistAndEmitGoal: (sessionId: string, goal: CoworkGoal | null) => void;
}

function mapDshGoalPhaseToStatus(rawStatus: unknown): CoworkGoalStatus {
  if (rawStatus === CoworkGoalStatus.Complete || rawStatus === 'completed') {
    return CoworkGoalStatus.Complete;
  }
  if (rawStatus === CoworkGoalStatus.Paused || rawStatus === 'cancelled') {
    return CoworkGoalStatus.Paused;
  }
  if (rawStatus === CoworkGoalStatus.Blocked) {
    return CoworkGoalStatus.Blocked;
  }
  if (rawStatus === CoworkGoalStatus.UsageLimited) {
    return CoworkGoalStatus.UsageLimited;
  }
  if (rawStatus === CoworkGoalStatus.BudgetLimited) {
    return CoworkGoalStatus.BudgetLimited;
  }
  return CoworkGoalStatus.Active;
}

export function extractGoalFromDshPayload(
  raw: unknown,
  defaultActivation?: CoworkGoalActivation,
): CoworkGoal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const container = raw as Record<string, unknown>;
  if (container.operation === DshGoalOperation.Clear) return null;

  // DSH nested shape:
  // `{ goal: { id, revision, objective, phase, maxGoalRounds, blockedReason? }, roundsStarted, createdAt, updatedAt }`
  // Also accepts flat `GoalView` (`{ id, revision, objective, phase, maxGoalRounds, roundsStarted, activation, ... }`)
  // and legacy flat mock shapes (`{ id, text/objective, status, createdAt, tokensUsed }`).
  const nested = container.goal && typeof container.goal === 'object' && !Array.isArray(container.goal)
    ? container.goal as Record<string, unknown>
    : null;
  const source = nested ?? container;

  const objective = typeof source.objective === 'string' && source.objective.trim()
    ? source.objective.trim()
    : typeof source.text === 'string' && source.text.trim()
      ? source.text.trim()
      : '';
  if (!objective) return null;

  const now = Date.now();
  const status = mapDshGoalPhaseToStatus(source.phase ?? source.status ?? container.phase ?? container.status);
  const revision = typeof source.revision === 'number' && Number.isSafeInteger(source.revision) && source.revision >= 1
    ? source.revision
    : undefined;
  const maxGoalRounds = typeof source.maxGoalRounds === 'number'
    && Number.isSafeInteger(source.maxGoalRounds)
    && source.maxGoalRounds >= 1
    ? source.maxGoalRounds
    : undefined;
  // Projection frames can arrive before the activation edge. Only active
  // goals may inherit continuation eligibility from the previous frame.
  const inheritedActivation = defaultActivation === CoworkGoalActivation.Armed && status !== CoworkGoalStatus.Active
    ? CoworkGoalActivation.Disarmed
    : defaultActivation;
  const activation = isCoworkGoalActivation(container.activation)
    ? container.activation
    : isCoworkGoalActivation(source.activation)
      ? source.activation
      : inheritedActivation;
  const createdAt = typeof container.createdAt === 'number'
    ? container.createdAt
    : typeof source.createdAt === 'number'
      ? source.createdAt
      : now;
  const updatedAt = typeof container.updatedAt === 'number'
    ? container.updatedAt
    : typeof source.updatedAt === 'number'
      ? source.updatedAt
      : now;
  const roundsStarted = typeof container.roundsStarted === 'number'
    ? container.roundsStarted
    : typeof source.roundsStarted === 'number'
      ? source.roundsStarted
      : typeof container.continuationTurns === 'number'
        ? container.continuationTurns
        : undefined;
  const rawBlocked = source.blockedReason && typeof source.blockedReason === 'object' && !Array.isArray(source.blockedReason)
    ? source.blockedReason as Record<string, unknown>
    : null;
  const blockedCode = rawBlocked && typeof rawBlocked.code === 'string' && rawBlocked.code.trim()
    ? rawBlocked.code.trim()
    : undefined;
  const blockedNote = rawBlocked
    ? (typeof rawBlocked.message === 'string' && rawBlocked.message.trim()
        ? rawBlocked.message.trim()
        : blockedCode)
    : undefined;
  const lastStatusNote = blockedNote
    ?? (typeof container.lastStatusNote === 'string' && container.lastStatusNote.trim()
      ? container.lastStatusNote.trim()
      : undefined);

  return {
    id: typeof source.id === 'string' && source.id ? source.id : `goal-${now}`,
    ...(revision !== undefined ? { revision } : {}),
    objective,
    status,
    ...(activation !== undefined ? { activation } : {}),
    ...(maxGoalRounds !== undefined ? { maxGoalRounds } : {}),
    ...(blockedCode ? { blockedCode } : {}),
    createdAt,
    updatedAt,
    tokensUsed: typeof container.tokensUsed === 'number'
      ? container.tokensUsed
      : typeof source.tokensUsed === 'number'
        ? source.tokensUsed
        : 0,
    ...(roundsStarted !== undefined ? { continuationTurns: Math.max(0, Math.floor(roundsStarted)) } : {}),
    ...(lastStatusNote ? { lastStatusNote } : {}),
    ...(status === CoworkGoalStatus.Paused ? { pausedAt: updatedAt } : {}),
    ...(status === CoworkGoalStatus.Blocked ? { blockedAt: updatedAt } : {}),
    ...(status === CoworkGoalStatus.Complete ? { completedAt: updatedAt } : {}),
  };
}

export function extractGoalFromProjections(
  projections: Record<string, unknown> | null,
  defaultActivation?: CoworkGoalActivation,
): CoworkGoal | null {
  if (!projections || typeof projections !== 'object') return null;
  const values = (projections.values as Record<string, unknown> | undefined) ?? projections;
  if (!values || typeof values !== 'object') return null;
  return extractGoalFromDshPayload(values.goal, defaultActivation);
}

export function activationForGoalOperation(
  operation: string,
  previous?: CoworkGoalActivation,
): CoworkGoalActivation | undefined {
  if (operation === DshGoalOperation.Create || operation === DshGoalOperation.Resume) {
    return CoworkGoalActivation.Armed;
  }
  if (
    operation === DshGoalOperation.Pause
    || operation === DshGoalOperation.Complete
    || operation === DshGoalOperation.Block
    || operation === DshGoalOperation.Clear
  ) {
    return CoworkGoalActivation.Disarmed;
  }
  if (operation === DshGoalOperation.Edit) {
    return previous;
  }
  return undefined;
}

const GoalGatewayError = { Internal: 'gateway/internal' } as const;

export function readGoalErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const rec = error as { code?: unknown; details?: unknown; cause?: unknown };
  if (typeof rec.code === 'string' && rec.code.startsWith('GOAL_')) return rec.code;
  const details = rec.details && typeof rec.details === 'object'
    ? rec.details as Record<string, unknown>
    : null;
  if (details && typeof details.code === 'string' && details.code.startsWith('GOAL_')) return details.code;
  // Native slash-command failures are returned as plain text, outside Typert.
  if (!rec.code && error instanceof Error
    && /^No goal is currently set(?:\.$|; \/goal (?:edit|pause|resume) requires one\. )/u.test(error.message)) {
    return CoworkGoalErrorCode.NotFound;
  }
  // DSH 0.3.0-rc.3 drops GoalError.code on the wire. Only recognize the
  // two exact assert-current failures, never arbitrary internal errors.
  if (rec.code === GoalGatewayError.Internal && error instanceof Error) {
    if (error.message === 'no current goal') return CoworkGoalErrorCode.NotFound;
    if (/^stale goal ref "[^"]+" revision \d+; current is "[^"]+" revision \d+$/u.test(error.message)) {
      return CoworkGoalErrorCode.StaleRevision;
    }
  }
  if (rec.cause) return readGoalErrorCode(rec.cause);
  return typeof rec.code === 'string' ? rec.code : undefined;
}

export function isGoalConflictError(error: unknown): boolean {
  const code = readGoalErrorCode(error);
  return code === CoworkGoalErrorCode.StaleRevision || code === CoworkGoalErrorCode.NotFound;
}

async function readAuthoritativeGoal(
  host: DshGoalControllerHost,
  client: DshTypertClient,
  dshSessionId: string,
  preferLiveRpc: boolean,
  fallbackActivation?: CoworkGoalActivation,
): Promise<CoworkGoal | null> {
  if (preferLiveRpc && typeof client.getGoal === 'function') {
    try {
      const view = await client.getGoal(dshSessionId);
      if (view !== undefined && view !== null) {
        return extractGoalFromDshPayload(view);
      }
      // `getGoal` explicitly returned undefined/null -> no goal exists on this live agent.
      return null;
    } catch {
      // Fall back to projections when a mock or transient RPC does not expose `goals/get`.
    }
  }
  const projections = await host.safeGetSessionProjections(client, dshSessionId);
  return extractGoalFromProjections(projections, fallbackActivation);
}

function defaultActivationForCommand(
  kind: GoalCommandKind,
  previous?: CoworkGoalActivation,
): CoworkGoalActivation {
  if (kind === GoalCommandKind.Create || kind === GoalCommandKind.Resume) {
    return CoworkGoalActivation.Armed;
  }
  if (kind === GoalCommandKind.Pause || kind === GoalCommandKind.Clear) {
    return CoworkGoalActivation.Disarmed;
  }
  return previous ?? CoworkGoalActivation.Disarmed;
}

export interface DispatchGoalCommandOptions {
  sessionId: string;
  command: string;
  submittedAttachments?: DshCommandSubmitAttachment[];
  client?: DshTypertClient;
  preparedSession?: EnsureGoalSessionResult;
  skipContextPrepare?: boolean;
  traceId?: string;
  provider?: string;
  model?: string;
  confirmationMode?: 'modal' | 'text';
  autoApprove?: boolean;
  requestId?: string;
  userMessageId?: string;
  awaitStream?: boolean;
  allowLegacyBridge?: boolean;
  beforeStartTurn?: () => void;
  onAccepted?: () => void;
  onCommandError?: (message: string) => void;
  onNonStartingComplete?: (goal: CoworkGoal | null) => void;
  checkAccess?: () => void;
}

export async function dispatchGoalCommand(
  host: DshGoalControllerHost,
  options: DispatchGoalCommandOptions,
): Promise<CoworkGoalCommandResult> {
  const {
    sessionId,
    command,
    submittedAttachments = [],
    confirmationMode = 'modal',
    autoApprove = false,
    awaitStream = false,
    allowLegacyBridge = true,
    checkAccess,
  } = options;

  host.assertNotPendingStop(sessionId);
  checkAccess?.();

  const client = options.client ?? await host.ensureReadyClient();
  checkAccess?.();
  const ensured = options.preparedSession ?? await host.ensureGoalSession(sessionId, checkAccess);
  const { dshSessionId, existingDshSessionId, boundFreshSession, lazyBridgePrefix, hadPriorCancel, agentId, storedGoal } = ensured;

  const existingProjections = existingDshSessionId
    ? await host.safeGetSessionProjections(client, dshSessionId)
    : null;
  checkAccess?.();
  const previousActivation = host.getActiveTurn(sessionId)?.currentGoal?.activation
    ?? (host.isLiveDshSession(dshSessionId) ? storedGoal?.activation : CoworkGoalActivation.Disarmed);
  const currentDshGoal = extractGoalFromProjections(existingProjections, previousActivation);

  let translated: TranslatedGoalCommand = translateGoalCommandToDsh(command, currentDshGoal);

  // Upgraded legacy OpenClaw session may carry a persisted SQLite goal before DSH
  // has any goal events. Bridge `/goal resume` into creating that goal in DSH, and
  // settle `/goal pause` directly when DSH has not created the goal yet.
  if (allowLegacyBridge && !currentDshGoal && storedGoal) {
    if (translated.kind === GoalCommandKind.Resume && storedGoal.objective.trim()) {
      const legacyObjective = storedGoal.objective.trim();
      translated = {
        kind: GoalCommandKind.Create,
        line: `/goal ${legacyObjective}`,
        objective: legacyObjective,
      };
    } else if (translated.kind === GoalCommandKind.Pause) {
      const now = Date.now();
      const pausedGoal: CoworkGoal = {
        ...storedGoal,
        status: CoworkGoalStatus.Paused,
        activation: CoworkGoalActivation.Disarmed,
        updatedAt: now,
        pausedAt: now,
      };
      host.persistAndEmitGoal(sessionId, pausedGoal);
      options.onAccepted?.();
      options.onNonStartingComplete?.(pausedGoal);
      return { goal: pausedGoal };
    }
  }

  const willStartGoalTurn =
    (translated.kind === GoalCommandKind.Create || translated.kind === GoalCommandKind.Resume)
    && !host.getActiveTurn(sessionId);

  let traceId = options.traceId ?? '';
  let provider = options.provider;
  let model = options.model;

  if (!options.skipContextPrepare) {
    const enableTools =
      translated.kind === GoalCommandKind.Create
      || translated.kind === GoalCommandKind.Resume
      || translated.kind === GoalCommandKind.Edit;
    const fullBind = boundFreshSession || willStartGoalTurn;
    if (fullBind || enableTools) {
      const prepared = await host.prepareGoalContext({
        client,
        sessionId,
        dshSessionId,
        agentId,
        label: translated.line,
        lazyBridgePrefix,
        fullBind,
        enableTools: fullBind || enableTools,
        checkAccess,
      });
      traceId = prepared.traceId || traceId;
      provider = prepared.provider ?? provider;
      model = prepared.model ?? model;
    }
  }

  const fallbackActivation = defaultActivationForCommand(translated.kind, previousActivation);

  if (willStartGoalTurn) {
    const turn = host.startGoalTurn({
      client,
      sessionId,
      dshSessionId,
      traceId,
      hadPriorCancel,
      currentGoal: currentDshGoal,
      provider,
      model,
      confirmationMode,
      autoApprove,
      requestId: options.requestId,
      userMessageId: options.userMessageId,
      checkAccess,
    });
    options.beforeStartTurn?.();

    let message: string | undefined;
    try {
      checkAccess?.();
      host.assertLocalWriteAllowed(agentId);
      const execution = await client.executeCommand({
        agentId: dshSessionId,
        line: translated.line,
        submittedAttachments,
      });
      checkAccess?.();
      if (!execution || execution.result.kind === 'error') {
        throw new Error(execution?.result.text ?? `DSH did not recognize goal command "${translated.line}"`);
      }
      message = execution.result.text;
      options.onAccepted?.();
    } catch (error) {
      host.failGoalTurn(sessionId, turn, error, checkAccess);
      throw error;
    }

    const projectedGoal = await readAuthoritativeGoal(
      host,
      client,
      dshSessionId,
      false,
      fallbackActivation,
    );
    checkAccess?.();
    const goal = projectedGoal ?? turn.currentGoal;
    turn.currentGoal = goal;
    host.persistAndEmitGoal(sessionId, goal);

    if (awaitStream) {
      await turn.streamTask;
    }
    return { goal, ...(message ? { message } : {}) };
  }

  options.beforeStartTurn?.();
  checkAccess?.();
  host.assertLocalWriteAllowed(agentId);
  const execution = await client.executeCommand({
    agentId: dshSessionId,
    line: translated.line,
    submittedAttachments,
  });
  checkAccess?.();
  if (!execution || execution.result.kind === 'error') {
    const errMsg = execution?.result.text ?? `DSH did not recognize goal command "${translated.line}"`;
    options.onCommandError?.(errMsg);
    throw new Error(errMsg);
  }
  options.onAccepted?.();

  const preferLiveRpc = translated.kind === GoalCommandKind.Show
    && host.isLiveDshSession(dshSessionId);
  const goal = await readAuthoritativeGoal(
    host,
    client,
    dshSessionId,
    preferLiveRpc,
    fallbackActivation,
  );
  checkAccess?.();
  const activeTurn = host.getActiveTurn(sessionId);
  if (activeTurn) {
    activeTurn.currentGoal = goal;
    if (translated.kind === GoalCommandKind.Pause || translated.kind === GoalCommandKind.Clear) {
      activeTurn.goalArmed = false;
    }
  }
  host.persistAndEmitGoal(sessionId, goal);
  options.onNonStartingComplete?.(goal);
  return { goal, ...(execution.result.text ? { message: execution.result.text } : {}) };
}

function buildGoalRef(goal: CoworkGoal | null): CoworkGoalRef | null {
  if (!goal || !goal.id || typeof goal.revision !== 'number' || !Number.isSafeInteger(goal.revision) || goal.revision < 1) {
    return null;
  }
  return { id: goal.id, revision: goal.revision };
}

function formatLegacyGoalResult(
  host: DshGoalControllerHost,
  sessionId: string,
  goal: CoworkGoal | null,
): CoworkGoalActionResult {
  host.persistAndEmitGoal(sessionId, goal);
  return { goal };
}

export async function dispatchGoalAction(
  host: DshGoalControllerHost,
  request: CoworkGoalActionRequest,
  checkAccess?: () => void,
): Promise<CoworkGoalActionResult> {
  const { sessionId, action } = request;
  host.assertNotPendingStop(sessionId);
  checkAccess?.();

  const client = await host.ensureReadyClient();
  checkAccess?.();
  const ensured = await host.ensureGoalSession(sessionId, checkAccess);
  const { dshSessionId, existingDshSessionId, boundFreshSession, lazyBridgePrefix, hadPriorCancel, agentId, storedGoal } = ensured;

  const existingProjections = existingDshSessionId
    ? await host.safeGetSessionProjections(client, dshSessionId)
    : null;
  checkAccess?.();
  const previousActivation = host.getActiveTurn(sessionId)?.currentGoal?.activation
    ?? (host.isLiveDshSession(dshSessionId) ? storedGoal?.activation : CoworkGoalActivation.Disarmed);
  const currentDshGoal = extractGoalFromProjections(existingProjections, previousActivation);

  // A completed goal is replaced via create, which has no ref parameter.
  // Never turn a stale edit into a replacement, or resurrect a cleared DSH
  // goal through the legacy bridge.
  if (request.ref && action === CoworkGoalActionKind.Edit && currentDshGoal?.status === CoworkGoalStatus.Complete
    && (request.ref.id !== currentDshGoal.id || request.ref.revision !== currentDshGoal.revision)) {
    const latest = await readAuthoritativeGoal(host, client, dshSessionId, true, previousActivation);
    checkAccess?.();
    host.persistAndEmitGoal(sessionId, latest);
    return { goal: latest, stale: true, code: latest ? CoworkGoalErrorCode.StaleRevision : CoworkGoalErrorCode.NotFound };
  }

  let effectiveAction: CoworkGoalActionKind = action;
  let objective = typeof request.objective === 'string' ? request.objective.trim() : undefined;
  const maxGoalRounds = typeof request.maxGoalRounds === 'number'
    && Number.isSafeInteger(request.maxGoalRounds)
    && request.maxGoalRounds >= 1
    ? request.maxGoalRounds
    : undefined;

  // Match `dsh-command-goal`: editing a completed goal creates a replacement goal.
  if (effectiveAction === CoworkGoalActionKind.Edit && currentDshGoal?.status === CoworkGoalStatus.Complete) {
    effectiveAction = CoworkGoalActionKind.Create;
    objective = objective || currentDshGoal.objective;
  }

  // Legacy OpenClaw SQLite goal bridge when DSH has no goal events yet.
  if (!currentDshGoal && storedGoal && !request.ref) {
    if (effectiveAction === CoworkGoalActionKind.Resume && storedGoal.objective.trim()) {
      effectiveAction = CoworkGoalActionKind.Create;
      objective = storedGoal.objective.trim();
    } else if (effectiveAction === CoworkGoalActionKind.Edit && objective) {
      effectiveAction = CoworkGoalActionKind.Create;
    } else if (effectiveAction === CoworkGoalActionKind.Pause) {
      const now = Date.now();
      return formatLegacyGoalResult(host, sessionId, {
        ...storedGoal,
        status: CoworkGoalStatus.Paused,
        activation: CoworkGoalActivation.Disarmed,
        updatedAt: now,
        pausedAt: now,
      });
    } else if (effectiveAction === CoworkGoalActionKind.Complete) {
      const now = Date.now();
      return formatLegacyGoalResult(host, sessionId, {
        ...storedGoal,
        status: CoworkGoalStatus.Complete,
        activation: CoworkGoalActivation.Disarmed,
        updatedAt: now,
        completedAt: now,
      });
    } else if (effectiveAction === CoworkGoalActionKind.Clear) {
      return formatLegacyGoalResult(host, sessionId, null);
    }
  }

  if (effectiveAction === CoworkGoalActionKind.Create && !objective) {
    throw new Error('Goal objective cannot be empty');
  }
  if (effectiveAction === CoworkGoalActionKind.Edit && !objective && maxGoalRounds === undefined) {
    throw new Error('Goal edit requires objective or maxGoalRounds');
  }

  const ref: CoworkGoalRef | null = request.ref ?? buildGoalRef(currentDshGoal);
  if (effectiveAction !== CoworkGoalActionKind.Create && !ref) {
    if (effectiveAction === CoworkGoalActionKind.Clear) {
      return formatLegacyGoalResult(host, sessionId, null);
    }
    throw new Error('No goal is currently set.');
  }

  const willStartGoalTurn =
    (effectiveAction === CoworkGoalActionKind.Create || effectiveAction === CoworkGoalActionKind.Resume)
    && !host.getActiveTurn(sessionId);

  const enableTools =
    effectiveAction === CoworkGoalActionKind.Create
    || effectiveAction === CoworkGoalActionKind.Resume
    || effectiveAction === CoworkGoalActionKind.Edit;
  const fullBind = boundFreshSession || willStartGoalTurn;
  let traceId = '';
  let provider: string | undefined;
  let model: string | undefined;
  if (fullBind || enableTools) {
    const prepared = await host.prepareGoalContext({
      client,
      sessionId,
      dshSessionId,
      agentId,
      label: `goals/${effectiveAction}`,
      lazyBridgePrefix,
      fullBind,
      enableTools: fullBind || enableTools,
      checkAccess,
    });
    traceId = prepared.traceId;
    provider = prepared.provider;
    model = prepared.model;
  }

  const runMutation = async (): Promise<CoworkGoal | null> => {
    checkAccess?.();
    host.assertLocalWriteAllowed(agentId);
    switch (effectiveAction) {
      case CoworkGoalActionKind.Create: {
        await client.createGoal(dshSessionId, {
          objective: objective!,
          ...(maxGoalRounds !== undefined ? { maxGoalRounds } : {}),
        });
        const view = await readAuthoritativeGoal(
          host,
          client,
          dshSessionId,
          true,
          CoworkGoalActivation.Armed,
        );
        return view;
      }
      case CoworkGoalActionKind.Edit: {
        const view = await client.editGoal(dshSessionId, ref!, {
          ...(objective !== undefined ? { objective } : {}),
          ...(maxGoalRounds !== undefined ? { maxGoalRounds } : {}),
        });
        return extractGoalFromDshPayload(view);
      }
      case CoworkGoalActionKind.Pause: {
        const view = await client.pauseGoal(dshSessionId, ref!);
        return extractGoalFromDshPayload(view);
      }
      case CoworkGoalActionKind.Resume: {
        const view = await client.resumeGoal(dshSessionId, ref!);
        return extractGoalFromDshPayload(view);
      }
      case CoworkGoalActionKind.Complete: {
        const view = await client.completeGoal(dshSessionId, ref!);
        return extractGoalFromDshPayload(view);
      }
      case CoworkGoalActionKind.Clear: {
        await client.clearGoal(dshSessionId, ref!);
        return null;
      }
    }
  };

  let turn: GoalTurnHandle | undefined;
  if (willStartGoalTurn) {
    turn = host.startGoalTurn({
      client,
      sessionId,
      dshSessionId,
      traceId,
      hadPriorCancel,
      currentGoal: currentDshGoal,
      provider,
      model,
      confirmationMode: 'modal',
      autoApprove: false,
      checkAccess,
    });
  }

  try {
    const goal = await runMutation();
    checkAccess?.();
    const resolved = goal ?? (turn?.currentGoal ?? null);
    const activeTurn = turn ?? host.getActiveTurn(sessionId);
    if (activeTurn) {
      activeTurn.currentGoal = effectiveAction === CoworkGoalActionKind.Clear ? null : resolved;
      if (
        effectiveAction === CoworkGoalActionKind.Pause
        || effectiveAction === CoworkGoalActionKind.Complete
        || effectiveAction === CoworkGoalActionKind.Clear
      ) {
        activeTurn.goalArmed = false;
      }
    }
    const finalGoal = effectiveAction === CoworkGoalActionKind.Clear ? null : resolved;
    host.persistAndEmitGoal(sessionId, finalGoal);
    return { goal: finalGoal };
  } catch (error) {
    if (turn) {
      host.failGoalTurn(sessionId, turn, error, checkAccess);
    }
    if (isGoalConflictError(error)) {
      const latest = await readAuthoritativeGoal(
        host,
        client,
        dshSessionId,
        true,
        CoworkGoalActivation.Disarmed,
      ).catch(() => currentDshGoal);
      checkAccess?.();
      host.persistAndEmitGoal(sessionId, latest);
      return {
        goal: latest,
        stale: true,
        code: readGoalErrorCode(error),
        message: error instanceof Error ? error.message : 'Goal state changed; please retry.',
      };
    }
    throw error;
  }
}
