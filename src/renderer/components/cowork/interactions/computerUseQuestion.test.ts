import { describe, expect, test } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../../shared/dshEngine/hostConstants';
import { ComputerUseQuestion, computerUseQuestion, presentComputerUseQuestion } from './computerUseQuestion';
import { emptyQuestionDraft, permissionDockAnswer, permissionDockRequest } from './questionDockModel';

const request = (item: Record<string, unknown>) => permissionDockRequest({
  requestId: DSH_QUESTION_REQUEST_ID_PREFIX + 'first', sessionId: 'chat', toolName: ASK_USER_QUESTION_TOOL_NAME,
  toolInput: { questions: [item] },
})!;
const choices = ['Allow for this session', 'Deny', 'Always allow', 'Always deny'];
const app = {
  id: ComputerUseQuestion.App, question: 'Control CountLab?', detail: 'Application access.',
  options: choices.map(label => ({ label })),
  intent: {
    kind: 'approval', approve: choices[0], reject: choices[1],
    remember: { approve: choices[2], reject: choices[3] }, subject: { name: 'CountLab' },
    display: { question: { zh: '允许操作吗？', en: 'Allow control?' }, detail: { zh: '按应用授权', en: 'Per app' } },
  },
};
const t = (key: string) => key;

describe('computer use when the desktop has to present the question', () => {
  test('preserves the target and all four wire choices while localizing the card', () => {
    const original = request(app);
    const localized = presentComputerUseQuestion(original, 'zh', t);
    const [question] = localized.questions;
    expect(question).toMatchObject({
      heading: 'CountLab · 允许操作吗？', title: '按应用授权', allowFreeText: false, allowSkip: false,
    });
    expect(question.options.map(option => option.label)).toEqual([
      'dshCuaAllowSession', 'coworkDeny', 'coworkApproveAlways', 'dshCuaDenyAlways',
    ]);
    question.options.forEach((option, index) => {
      const draft = { ...emptyQuestionDraft(), answers: { [question.id]: [option.id] } };
      expect(permissionDockAnswer(localized, draft)).toEqual({
        behavior: 'allow', updatedInput: { answers: [{ id: question.id, selected: [choices[index]] }] },
      });
    });
    expect(presentComputerUseQuestion(original, 'en', t).questions[0].heading).toBe('CountLab · Allow control?');
    expect(original.questions[0].options.map(option => option.label)).toEqual(choices);
  });

  test('uses local translations when IPC has clipped the DSH display dictionaries', () => {
    const display = { question: '[truncated-depth]', detail: '[truncated-depth]' };
    const clipped = request({ ...app, intent: { ...app.intent, display } });
    expect(presentComputerUseQuestion(clipped, 'zh', t).questions[0]).toMatchObject({
      heading: 'CountLab · dshCuaAppQuestion', title: 'dshCuaAppDetail', allowFreeText: false, allowSkip: false,
    });
  });

  test('system input and first use do not acquire persistent choices', () => {
    const system = request({
      ...app, id: ComputerUseQuestion.SystemInput, options: app.options.slice(0, 2),
      intent: { ...app.intent, subject: undefined, remember: undefined },
    });
    const [question] = presentComputerUseQuestion(system, 'zh', t).questions;
    expect(question.heading).toBe('允许操作吗？');
    expect(question.options.map(option => option.id)).toEqual(choices.slice(0, 2));
    const notice = request({
      id: ComputerUseQuestion.FirstUse, question: 'New feature: computer use', detail: 'Host notice',
      options: [{ label: 'Got it' }],
    });
    expect(presentComputerUseQuestion(notice, 'zh', t).questions[0].options)
      .toEqual([{ id: 'Got it', label: 'dshCuaUnderstood' }]);
  });

  test('does not treat ordinary questions or arbitrary option values as approvals', () => {
    for (const item of [
      { ...app, intent: undefined }, { ...app, id: 'other' }, { ...app, options: [{ label: 'Different' }] },
      { ...app, id: ComputerUseQuestion.FirstUse, intent: undefined, detail: undefined },
    ]) {
      const original = request(item);
      expect(presentComputerUseQuestion(original, 'zh', t)).toBe(original);
    }
    expect(computerUseQuestion({ ...request(app).permission, requestId: 'plugin' })).toBeNull();
    expect(computerUseQuestion({ ...request(app).permission, toolUseId: 'model-call' })).toBeNull();
  });
});
