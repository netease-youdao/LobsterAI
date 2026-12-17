import {
  type CoworkPlanState,
  type CoworkSetPlanModeResult,
  DEFAULT_COWORK_PLAN_STATE,
  effectivePlanModeActive,
} from '../../../shared/cowork/planMode';
import type { DshTypertClient } from '../dsh/dshTypertClient';

export const DshPlanCommandLine = {
  Enter: '/plan',
  Exit: '/plan off',
} as const;

export function parseDshPlanProjection(raw: unknown): CoworkPlanState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.active !== 'boolean') return null;
  return {
    active: record.active,
    pending: record.pending === true,
  };
}

export function extractPlanFromProjections(
  projections: Record<string, unknown> | null,
): CoworkPlanState {
  if (!projections || typeof projections !== 'object') {
    return { ...DEFAULT_COWORK_PLAN_STATE };
  }
  const values = (projections.values as Record<string, unknown> | undefined) ?? projections;
  if (!values || typeof values !== 'object') {
    return { ...DEFAULT_COWORK_PLAN_STATE };
  }
  return parseDshPlanProjection(values.plan) ?? { ...DEFAULT_COWORK_PLAN_STATE };
}

export function samePlanState(
  a: CoworkPlanState | undefined,
  b: CoworkPlanState,
): boolean {
  return Boolean(a && a.active === b.active && a.pending === b.pending);
}

export async function executeDshPlanCommand(params: {
  client: DshTypertClient;
  dshSessionId: string;
  active: boolean;
  safeGetSessionProjections: (client: DshTypertClient, dshSessionId: string) => Promise<Record<string, unknown> | null>;
  checkAccess?: () => void;
}): Promise<CoworkSetPlanModeResult> {
  const { client, dshSessionId, active, safeGetSessionProjections, checkAccess } = params;
  const line = active ? DshPlanCommandLine.Enter : DshPlanCommandLine.Exit;
  checkAccess?.();
  const execution = await client.executeCommand({
    agentId: dshSessionId,
    line,
    submittedAttachments: [],
  });
  checkAccess?.();
  if (!execution || execution.result.kind === 'error') {
    throw new Error(execution?.result.text ?? `DSH did not recognize plan command "${line}"`);
  }
  const projections = await safeGetSessionProjections(client, dshSessionId);
  checkAccess?.();
  const plan = extractPlanFromProjections(projections);
  return {
    plan,
    ...(execution.result.text ? { outcomeText: execution.result.text } : {}),
  };
}

/**
 * Ensure DSH's native `plan-mode` state matches `desiredActive` before calling
 * `session/prompt` (used for newly created sessions started with Plan Mode on,
 * or `/plan <message>` submissions) so the prompt keeps a normal `rpcId` receipt.
 */
export async function syncPlanModeBeforePrompt(params: {
  client: DshTypertClient;
  dshSessionId: string;
  desiredActive: boolean;
  knownPlan?: CoworkPlanState | null;
  safeGetSessionProjections: (client: DshTypertClient, dshSessionId: string) => Promise<Record<string, unknown> | null>;
  onPlanUpdated?: (plan: CoworkPlanState) => void;
  checkAccess?: () => void;
}): Promise<CoworkPlanState> {
  const { client, dshSessionId, desiredActive, knownPlan, safeGetSessionProjections, onPlanUpdated, checkAccess } = params;
  if (typeof client.executeCommand !== 'function') {
    return knownPlan ?? { ...DEFAULT_COWORK_PLAN_STATE };
  }
  const current = knownPlan ?? extractPlanFromProjections(
    await safeGetSessionProjections(client, dshSessionId),
  );
  if (effectivePlanModeActive(current) === desiredActive) {
    return current;
  }
  const result = await executeDshPlanCommand({
    client,
    dshSessionId,
    active: desiredActive,
    safeGetSessionProjections,
    checkAccess,
  });
  onPlanUpdated?.(result.plan);
  return result.plan;
}
