import { DEFAULT_LOBSTER_RETRY_POLICY } from './empty-stop-guard.mjs';

const GATEWAY_STATUSES = new Set(['502', '503', '504']);

// Keep the exact default policy object as an opt-in marker. Explicit provider
// policies and adapters registered by other plugins retain their own budgets.
export function createGatewayRetryPolicy(resolveRetryPolicy) {
  const defaultPolicy = resolveRetryPolicy(DEFAULT_LOBSTER_RETRY_POLICY, 'lobster-model-bridge: default');
  const gatewayPolicy = resolveRetryPolicy({
    ...DEFAULT_LOBSTER_RETRY_POLICY,
    maxRetries: 5,
    backoff: { initialDelayMs: 1000, maxDelayMs: 16000, jitterRatio: 0.1 },
  }, 'lobster-model-bridge: gateway');
  return {
    defaultPolicy,
    forFailure(policy, failure) {
      if (policy !== defaultPolicy || failure.code !== 'SERVER') return;
      // Some OpenAI-compatible SDKs only report "<status> <body>". Never
      // promote an HTTP code quoted inside another failure's response body.
      const status = failure.status ?? (typeof failure.message === 'string'
        ? /^\s*(?:HTTP\s+)?(\d{3})\b/i.exec(failure.message)?.[1]
        : undefined);
      if (GATEWAY_STATUSES.has(typeof status === 'number' ? String(status) : status)) return gatewayPolicy;
    },
  };
}
