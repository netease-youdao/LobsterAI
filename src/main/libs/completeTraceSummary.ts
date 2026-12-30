import { CoworkTurnUsageBillingScope } from '../../shared/cowork/llmTurnUsage';

// LlmTraceUsageService limits a trace summary to the first 1,000 ledger
// entries. The usage detail API aggregates all batches in a single snapshot.
const TRACE_ROW_LIMIT = 1_000;

interface UsageLocation {
  found: boolean;
  sessionId: string;
  turnId: string;
  startDate: string;
  endDate: string;
  snapshotId: string;
}

interface TurnDetail {
  summary?: Record<string, unknown>;
  calls?: { total?: number };
}

export async function completeTraceSummary(
  traceId: string,
  summary: unknown,
  getEnterpriseId: () => number | undefined,
  read: (path: string) => Promise<unknown>,
): Promise<unknown> {
  const original = summary as Record<string, unknown> | undefined;
  if (original?.requestCount !== TRACE_ROW_LIMIT || original.traceId !== traceId || original.mediaPending) return summary;
  const scope = original.billingScope;
  const enterpriseId = getEnterpriseId();
  if (scope !== CoworkTurnUsageBillingScope.Personal
    && (scope !== CoworkTurnUsageBillingScope.Enterprise || !enterpriseId || !Number.isSafeInteger(enterpriseId))) return summary;
  const base = scope === CoworkTurnUsageBillingScope.Enterprise
    ? `/api/enterprise/${enterpriseId}/usage-conversations` : '/api/user/usage-conversations';

  // The ledger session can differ from the desktop session (forks, IM, cron).
  // Only request one detail row. The server returns the complete total with it.
  const location = await read(`${base}/locate?${new URLSearchParams({ traceId })}`) as UsageLocation | undefined;
  if (location?.found !== true || location.turnId !== traceId || !location.sessionId
    || !location.startDate || !location.endDate || !location.snapshotId || enterpriseId !== getEnterpriseId()) return summary;
  const { sessionId, turnId, startDate, endDate, snapshotId } = location;
  const query = new URLSearchParams({ sessionId, turnId, startDate, endDate, snapshotId, pageSize: '1' });
  const detail = await read(`${base}/turn?${query}`) as TurnDetail | undefined;
  const full = detail?.summary;
  const count = full?.requestCount;
  if (enterpriseId !== getEnterpriseId() || full?.traceId !== traceId || full.billingScope !== scope
    || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= TRACE_ROW_LIMIT || count !== detail?.calls?.total
    || typeof full.creditsUsed !== 'number' || !Number.isFinite(full.creditsUsed)
    || full.creditsUsed < Number(original.creditsUsed)) return summary;
  // Replace rather than sum: the first 1,000 charges (including media) are
  // part of the full total, as is the ledger's per-entry display rounding.
  return full;
}
