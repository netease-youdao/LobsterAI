import { OpenClawProviderId } from '../../../shared/providers';

// Match the bundled DSH DeepSeek adapter. These are the public plan IDs
// verified on every enabled upstream, including the two fallback routes.
export const DSH_DEEPSEEK_DEFAULT_MAX_TOKENS = 256_000;
const PLAN_DEEPSEEK_MODELS = new Set([
  'deepseek-flash',
  'deepseek-v4-pro',
  'deepseek-v4-flash',
  'deepseek-v4-flash-vision-exp',
]);

export function isDshPlanDeepSeek(provider?: string, model?: string): boolean {
  return provider === OpenClawProviderId.LobsteraiServer && !!model && PLAN_DEEPSEEK_MODELS.has(model);
}
