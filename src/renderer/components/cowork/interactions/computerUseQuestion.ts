import { ASK_USER_QUESTION_TOOL_NAME } from '../../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../../shared/dshEngine/hostConstants';
import type { LanguageType } from '../../../services/i18n';
import type { CoworkPermissionRequest } from '../../../types/cowork';
import type { DockRequest } from './questionDockModel';

export const ComputerUseQuestion = {
  FirstUse: 'cua-first-use',
  App: 'cua-app-access',
  SystemInput: 'cua-system-input',
} as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// DSH sends blocking, single-question requests without a tool call ID. A
// model-supplied question with the same ID has no host-only detail or intent.
export function computerUseQuestion(permission: CoworkPermissionRequest) {
  const questions = permission.toolInput?.questions;
  if (permission.toolName !== ASK_USER_QUESTION_TOOL_NAME || !permission.requestId.startsWith(DSH_QUESTION_REQUEST_ID_PREFIX)
    || !Array.isArray(questions) || questions.length !== 1 || permission.toolUseId || permission.toolInput.wait) return null;
  const item = record(questions[0]);
  if (typeof item.detail !== 'string' || !item.detail || !Array.isArray(item.options) || item.multiSelect) return null;
  if (item.id === ComputerUseQuestion.FirstUse && !item.intent && item.question === 'New feature: computer use'
    && item.options.length === 1 && record(item.options[0]).label === 'Got it') return { id: item.id };
  if (item.id !== ComputerUseQuestion.App && item.id !== ComputerUseQuestion.SystemInput) return null;
  const intent = record(item.intent);
  const name = record(intent.subject).name;
  if (intent.kind !== 'approval' || typeof intent.approve !== 'string' || typeof intent.reject !== 'string'
    || (item.id === ComputerUseQuestion.App && (typeof name !== 'string' || !name.trim()))) return null;
  const display = record(intent.display);
  const question = record(display.question);
  const detail = record(display.detail);
  const remember = record(intent.remember);
  const labels = new Map([
    [intent.approve, 'dshCuaAllowSession'], [intent.reject, 'coworkDeny'],
  ]);
  if (intent.remember) {
    if (typeof remember.approve !== 'string' || typeof remember.reject !== 'string') return null;
    labels.set(remember.approve, 'coworkApproveAlways');
    labels.set(remember.reject, 'dshCuaDenyAlways');
  }
  if (item.options.length !== labels.size || !item.options.every(option => {
    const label = record(option).label;
    return typeof label === 'string' && labels.has(label);
  })) return null;
  return { id: item.id, name, question, detail, labels, persistent: Boolean(intent.remember) };
}

// Only change presentation. The DSH answer uses the original option IDs,
// including the distinct "remember" values, in every language.
export function presentComputerUseQuestion(request: DockRequest, language: LanguageType, t: (key: string) => string): DockRequest {
  const prompt = computerUseQuestion(request.permission);
  if (!prompt || request.questions.length !== 1) return request;
  const base = { ...request.questions[0], allowFreeText: false, allowSkip: false };
  if (prompt.id === ComputerUseQuestion.FirstUse) {
    return { ...request, questions: [{
      ...base, heading: t('dshCuaTitle'), title: t('dshCuaFirstUseDetail'),
      options: base.options.map(option => ({ ...option, label: t('dshCuaUnderstood') })),
    }] };
  }
  // The standard IPC depth limit can remove the nested locale maps.
  const system = prompt.id === ComputerUseQuestion.SystemInput;
  const localized = (value: unknown, key: string) => typeof value === 'string' && value.trim() ? value : t(key);
  const question = localized(prompt.question[language], system ? 'dshCuaSystemQuestion' : 'dshCuaAppQuestion');
  const detail = localized(prompt.detail[language], system ? 'dshCuaSystemDetail'
    : prompt.persistent ? 'dshCuaAppDetail' : 'dshCuaSessionDetail');
  return { ...request, questions: [{
    ...base, heading: prompt.name ? `${prompt.name} · ${question}` : question, title: detail,
    options: base.options.map(option => ({ ...option, label: t(prompt.labels.get(option.id)!) })),
  }] };
}
