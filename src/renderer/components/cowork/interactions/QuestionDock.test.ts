import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { PlanReviewProtocol } from '../../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../../shared/dshEngine/hostConstants';
import type { CoworkPermissionRequest } from '../../../types/cowork';
import { saveInteractionDraft } from './interactionDraft';
import QuestionDock, { QuestionDockCard } from './QuestionDock';
import { permissionDockRequest } from './questionDockModel';

vi.mock('../../../services/cowork', () => ({ coworkService: { respondToPermission: vi.fn() } }));
vi.mock('../../../services/i18n', () => ({ i18nService: { t: (key: string) => key, getLanguage: () => 'en' } }));
vi.mock('./questionDock.css', () => ({}));

const options = [{ label: 'A (Recommended)' }, { label: 'B', description: 'second' }];

const plugin: CoworkPermissionRequest = {
  sessionId: 's', requestId: 'r', toolName: 'AskUserQuestion',
  toolInput: { questions: [{ question: 'Which?', options }, { question: 'When?', options }] },
};

const native = (question: Record<string, unknown>): CoworkPermissionRequest => ({
  sessionId: 's', requestId: 'openclaw-question:q', toolName: 'ask_user',
  toolInput: { id: 'q', sessionKey: 'k', expiresAtMs: Date.now() + 60_000, status: 'pending', questions: [question] },
});

const renderCard = (permission: CoworkPermissionRequest, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(QuestionDockCard, { request: permissionDockRequest(permission)!, ...props }));

describe('QuestionDockCard', () => {
  test('restores plan feedback only for the same session and review request on remount', () => {
    const review = {
      ...plugin,
      requestId: `${DSH_QUESTION_REQUEST_ID_PREFIX}plan-1`,
      toolInput: { questions: [{
        id: PlanReviewProtocol.QuestionId,
        question: 'Approve this plan?',
        intent: { kind: PlanReviewProtocol.IntentKind },
        options: [{ label: PlanReviewProtocol.ApproveLabel }, { label: PlanReviewProtocol.KeepPlanningLabel }],
      }] },
    };
    const storage = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } });
    try {
      const feedback = '  Revise step 2\nKeep step 3  ';
      saveInteractionDraft(`plan-review:${permissionDockRequest(review)!.key}`, { feedback });
      expect(renderCard({ ...review, sessionId: 'other' })).not.toContain(feedback);
      expect(renderCard({ ...review, requestId: `${DSH_QUESTION_REQUEST_ID_PREFIX}plan-2` })).not.toContain(feedback);
      const html = renderCard(review);
      expect(html).toContain(`${feedback}</textarea>`);
      expect(html).toContain('coworkPlanReviewSendFeedback');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('keeps the heading and controls fixed while long subtitles and the full request scroll', () => {
    const html = renderCard({ ...plugin, toolInput: { questions: [{
      title: 'Generate?', question: 'Full scene description', subtitle: '200 credits', options,
    }] } });
    expect(html).toContain('<h2>Generate?</h2>');
    expect(html).toContain('<p class="cowork-question-description">Full scene description</p>');
    expect(html.indexOf('200 credits')).toBeGreaterThan(html.indexOf('class="cowork-question-page"'));
    expect(html.indexOf('200 credits')).toBeLessThan(html.indexOf('Full scene description'));
  });

  test('shows the pricing subtitle in a video confirmation', () => {
    const html = renderCard({ ...plugin, toolInput: { questions: [{
      question: 'Confirm video generation?', subtitle: 'Video price depends on model, duration and resolution.', options,
    }] } });
    expect(html).toContain('Video price depends on model, duration and resolution.');
  });

  test('renders one plugin question at a time with numbered options, free text and skip', () => {
    const html = renderCard(plugin, { queueCount: 2 });
    expect(html).toContain('<h2>Which?</h2>');
    expect(html).not.toContain('When?');
    expect(html).toContain('1 / 2');
    expect(html.match(/class="cowork-question-option/g)).toHaveLength(2);
    expect(html).toContain('<strong>A coworkQuestionDockRecommended</strong>');
    expect(html).toContain('is-highlighted');
    expect(html).toContain('<textarea');
    expect(html).toContain('cowork-question-skip');
    expect(html).toContain('coworkQuestionDockQueue');
  });

  test.each([true, false])('saved-login confirmation hides free text and respects allowSkip=%s', allowSkip => {
    const html = renderCard({ ...plugin, toolInput: { questions: [{
      question: 'Allow saved login?', options, isOther: false, allowSkip,
    }] } });
    expect(html).not.toContain('<textarea');
    expect(html.includes('cowork-question-skip')).toBe(allowSkip);
    expect(html.match(/class="cowork-question-option/g)).toHaveLength(2);
  });

  test('native questions cannot be skipped and only accept typed answers when allowed', () => {
    const plain = renderCard(native({ questionId: 'style', header: 'Style', question: 'Which style?', options }));
    expect(plain).not.toContain('cowork-question-skip');
    expect(plain).not.toContain('<textarea');
    expect(plain).not.toContain('<footer');
    const other = renderCard(native({ questionId: 'style', header: 'Style', question: 'Which style?', options, isOther: true }));
    expect(other).toContain('<textarea');
    expect(other).not.toContain('cowork-question-skip');
  });

  test('collapses through a toggle rather than a close button', () => {
    const html = renderCard(plugin);
    expect(html).toContain('class="cowork-question-collapse"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-label="coworkQuestionDockCollapse"');
  });

  test('a collapsed card keeps the current question on one row', () => {
    const storage = new Map([['cowork:interaction-draft:question-dock:s:r', JSON.stringify({
      step: 1, answers: {}, freeText: {}, skipped: [], collapsed: true,
    })]]);
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    });
    try {
      const html = renderCard(plugin);
      expect(html).toContain('class="cowork-question-dock is-collapsed"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('title="coworkQuestionDockExpand"');
      expect(html).toContain('<strong>When?</strong><span>2 / 2</span>');
      expect(html).not.toContain('cowork-question-option');
      expect(html).not.toContain('<textarea');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('is not rendered while hidden', () => {
    expect(renderCard(plugin, { hidden: true })).toBe('');
  });
});

describe('QuestionDock', () => {
  test('shows only requests from the open session and skips ones the dock cannot render', () => {
    const other = { ...plugin, requestId: 'other', sessionId: 'other' };
    const approval: CoworkPermissionRequest = { sessionId: 's', requestId: 'p', toolName: 'Bash', toolInput: { command: 'ls' } };
    expect(renderToStaticMarkup(createElement(QuestionDock, { sessionId: 's', permissions: [approval, other] }))).toBe('');
    const html = renderToStaticMarkup(createElement(QuestionDock, { sessionId: 's', permissions: [approval, other, plugin] }));
    expect(html).toContain('<h2>Which?</h2>');
    expect(html).not.toContain('coworkQuestionDockQueue');
  });
});
