import type { CoworkErrorDetail } from './errorDetail';

export const MODEL_SERVER_ERROR = 'SERVER';

// Keep this aligned with the host's gateway-retry.mjs. A quoted upstream
// status in the body must never override the actual response status.
export function getGatewayHttpCode(code: unknown, status: unknown, message?: unknown): string | undefined {
  if (code !== MODEL_SERVER_ERROR) return undefined;
  const value = status ?? (typeof message === 'string'
    ? /^\s*(?:HTTP\s+)?(\d{3})\b/i.exec(message)?.[1]
    : undefined);
  return (typeof value === 'string' || typeof value === 'number') && /^50[234]$/.test(String(value))
    ? String(value)
    : undefined;
}

/** Older persisted errors only carried the status at the beginning of the message. */
export function getGatewayErrorCode(metadata?: { error?: string; errorDetail?: CoworkErrorDetail }): string | undefined {
  if (!metadata?.error) return undefined;
  const detail = metadata.errorDetail;
  return getGatewayHttpCode(detail?.providerErrorType, detail?.httpCode, metadata.error);
}

export function gatewayFailureLabel(code: string, attempts: string | undefined, translate: (key: string) => string): string {
  if (attempts && /^[1-9]\d*$/.test(attempts)) {
    return translate('coworkGatewayExhausted').replace('{code}', code).replace('{attempt}', attempts);
  }
  return translate('coworkGatewayUnavailable').replace('{code}', code);
}

export const modelGatewayTranslations = {
  zh: {
    coworkGatewayRetrying: '模型服务暂时不可用（HTTP {code}），正在重试 {attempt}/{max}',
    coworkGatewayRecovered: '模型服务已恢复，已继续执行',
    coworkGatewayFailed: '模型服务未恢复，已重试 {attempt} 次',
    coworkGatewayStopped: '已停止重试模型请求',
    coworkGatewayUnavailable: '模型服务暂时不可用（HTTP {code}）。请稍后继续执行，或切换模型。',
    coworkGatewayExhausted: '已重试 {attempt} 次，模型服务仍不可用（HTTP {code}）。继续前请核对已完成的操作。',
    coworkGatewayContinue: '继续执行',
    coworkGatewayModelBusy: '模型选择暂不可用，请稍后重试。',
    coworkGatewayContinuePrompt: '请核对已有文件和工具结果，从上次中断处继续，跳过已完成的操作。若无法确认写入、发送或提交是否成功，先问我。',
  },
  en: {
    coworkGatewayRetrying: 'Model service unavailable (HTTP {code}). Retrying {attempt}/{max}',
    coworkGatewayRecovered: 'Model service recovered. Task resumed.',
    coworkGatewayFailed: 'Model service still unavailable after retry {attempt}',
    coworkGatewayStopped: 'Stopped retrying the model request',
    coworkGatewayUnavailable: 'The model service is temporarily unavailable (HTTP {code}). Continue later or switch models.',
    coworkGatewayExhausted: 'The model service is still unavailable after retry {attempt} (HTTP {code}). Check completed actions before continuing.',
    coworkGatewayContinue: 'Continue task',
    coworkGatewayModelBusy: 'Model selection is temporarily unavailable. Please try again shortly.',
    coworkGatewayContinuePrompt: 'Check existing files and tool results, then continue from the interruption. Only do the remaining work. Do not repeat completed actions. If a write, send or submission has an uncertain outcome, ask me before repeating it.',
  },
} as const;
