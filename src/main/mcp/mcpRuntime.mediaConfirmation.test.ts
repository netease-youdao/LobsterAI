import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  ConfirmationBehavior,
  MediaConfirmationAction,
  MediaConfirmationGrant,
  MediaConfirmationKind,
  MediaConfirmationPolicy,
  MediaConfirmationReason,
  VideoReferenceKind,
} from '../../shared/media/confirmation';
import type { LocalQuestionState, QuestionDecisionOptions } from '../../shared/remote/questions';
import { t } from '../i18n';
import { imageConfirmationQuestions } from '../mediaGenerationConfirmation';
import { RemoteQuestionService } from '../remote/remoteQuestionService';
import type { RemoteStore } from '../remote/remoteStore';
import { videoConfirmationQuestions } from '../videoGenerationConfirmation';
import { McpRuntime } from './mcpRuntime';

const mockWindows = vi.hoisted(() => ({ current: [] as Array<{ isDestroyed: () => boolean; webContents: { send: ReturnType<typeof vi.fn> } }> }));

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => process.cwd()),
    getName: vi.fn(() => 'LobsterAI'),
    getPath: vi.fn(() => ''),
    isPackaged: false,
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => mockWindows.current),
  },
}));

vi.mock('../libs/openclawLocalSessionResolver', () => ({
  resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey: vi.fn((_db: unknown, key: string) =>
    key === 'agent:main:cowork-1' ? 'session-1' : null,
  ),
}));

async function createFixture(options?: { anonymous?: boolean; withDesktopWindow?: boolean }) {
  const send = vi.fn();
  mockWindows.current = options?.withDesktopWindow === false
    ? []
    : [{ isDestroyed: () => false, webContents: { send } }];

  const values = new Map<string, unknown>();
  const publishedQuestions: Array<{ sessionId: string; question: Record<string, unknown> }> = [];
  const store = {
    entries: (prefix: string) => [...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    get: vi.fn((key: string) => structuredClone(values.get(key) ?? null)),
    put: vi.fn((key: string, value: unknown) => { values.set(key, structuredClone(value)); }),
    transaction: vi.fn((action: () => unknown) => {
      const previous = new Map(values);
      try {
        return action();
      } catch (error) {
        values.clear();
        previous.forEach((v, k) => values.set(k, v));
        throw error;
      }
    }),
    updateQuestion: vi.fn((sessionId: string, question: Record<string, unknown>) => {
      publishedQuestions.push({ sessionId, question: structuredClone(question) });
    }),
  };

  const binding = {
    runId: 'run-1',
    owner: options?.anonymous ? null : { userId: 'user-1', scopeKey: 'personal' },
    agentId: 'main',
    cwd: '/work',
  };
  const questionService = new RemoteQuestionService(store as unknown as RemoteStore, () => binding);
  const permissionSessions = new Map<string, string>();
  let accountCurrent = true;
  const runtime = new McpRuntime({
    permissionSessions,
    captureAccountSnapshot: () => () => accountCurrent,
    registerQuestion: input => questionService.register(input),
    settleQuestion: (id, result) => questionService.settle(id, result),
    getStore: () => ({ getDatabase: () => ({}) }) as never,
    syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: false })),
  });
  await runtime.startAskUserServer();

  const latestPendingQuestion = (): LocalQuestionState => {
    const pending = [...values.entries()]
      .filter(([key]) => key.startsWith('questionDecision:'))
      .map(([, value]) => (value as { state: LocalQuestionState }).state)
      .filter(state => state.status === 'pending');
    expect(pending.length).toBeGreaterThan(0);
    return pending[pending.length - 1];
  };

  const mobileOpts = (state: LocalQuestionState, submissionId = 'mobile-1'): QuestionDecisionOptions => ({
    submissionId,
    source: 'mobile',
    expectedVersion: state.questionVersion,
    operationDigest: state.operationDigest,
    beforeDispatch: () => {},
  });

  return {
    runtime,
    questionService,
    publishedQuestions,
    send,
    latestPendingQuestion,
    mobileOpts,
    invalidateAccount: () => { accountCurrent = false; },
    cleanup: async () => {
      await (runtime as unknown as { bridgeServer?: { stop: () => Promise<void> } }).bridgeServer?.stop();
    },
  };
}

describe('McpRuntime remote paid-media confirmation', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockWindows.current = [];
  });

  test('publishes image confirmation to remote control and approves once from mobile without desktop focus', async () => {
    const f = await createFixture({ withDesktopWindow: true });
    try {
      const questions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const confirmationPromise = f.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          turnGroup: 'turn-1',
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });

      const remoteState = f.latestPendingQuestion();
      expect(remoteState.title).toBe(t('mediaExtraImageConfirmTitle'));
      expect(remoteState.remoteAllowed).toBe(true);
      expect(remoteState.requiresLocalAction).toBe(false);
      expect(remoteState.allowCancel).toBe(true);
      expect(remoteState.questions).toHaveLength(1);
      expect(remoteState.questions[0].questionId).toBe('media_confirm_image');
      expect(remoteState.questions[0].isOther).toBe(false);
      expect(remoteState.questions[0].allowSkip).toBe(false);
      expect(remoteState.questions[0].question).toContain('22');
      expect(remoteState.questions[0].options.map(option => option.label)).toEqual([
        t('mediaVideoConfirmAccept'),
        t('mediaImageConfirmTurn'),
      ]);

      const outcome = await f.questionService.submit(
        remoteState.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        f.mobileOpts(remoteState, 'mobile-img-once'),
      );
      expect(outcome).toMatchObject({
        kind: 'confirmed',
        status: 'answered',
        state: { status: 'answered', resolution: { source: 'mobile' } },
      });

      const response = await confirmationPromise;
      expect(response).toMatchObject({
        behavior: ConfirmationBehavior.Allow,
        answers: { [questions[0].question]: t('mediaVideoConfirmAccept') },
      });
      expect(response?.grant).toBeUndefined();
    } finally {
      await f.cleanup();
    }
  });

  test('approving "continue all this turn" from mobile grants turn approval and settles sibling queued confirmations', async () => {
    const f = await createFixture();
    try {
      const questions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const firstPromise = f.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          turnGroup: 'turn-batch',
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      const firstState = f.latestPendingQuestion();

      const secondPromise = f.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          turnGroup: 'turn-batch',
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      const secondState = f.latestPendingQuestion();
      expect(secondState.questionId).not.toBe(firstState.questionId);

      const outcome = await f.questionService.submit(
        firstState.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaImageConfirmTurn')] } } },
        f.mobileOpts(firstState, 'mobile-img-turn'),
      );
      expect(outcome).toMatchObject({
        kind: 'confirmed',
        status: 'answered',
        state: { resolution: { source: 'mobile', answers: { media_confirm_image: [t('mediaImageConfirmTurn')] } } },
      });

      const [firstResponse, secondResponse] = await Promise.all([firstPromise, secondPromise]);
      expect(firstResponse).toMatchObject({ behavior: ConfirmationBehavior.Allow, grant: MediaConfirmationGrant.Turn });
      expect(secondResponse).toMatchObject({ behavior: ConfirmationBehavior.Allow, grant: MediaConfirmationGrant.Turn });
      expect(f.questionService.getState(secondState.questionId)?.status).toBe('answered');
    } finally {
      await f.cleanup();
    }
  });

  test('publishes video confirmation with structured specs and supports mobile cancel and desktop settlement', async () => {
    const f = await createFixture();
    try {
      const videoQuestions = videoConfirmationQuestions(
        {
          model: 'kling-v2-master',
          params: { resolution: '1080p', durationSeconds: 5, aspectRatio: '16:9', audio: true },
          prompt: 'A golden retriever surfing on ocean waves at sunset',
          portalUrl: 'https://example.com/tasks',
          references: [{ kind: VideoReferenceKind.Image, thumbnail: 'https://example.com/ref.png' }],
        },
        { pricing: { billingUnit: 'per_second', costYuan: 0.24 } },
        t,
      );

      const firstPromise = f.runtime.askUserInternal(videoQuestions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Video,
          isCurrent: () => true,
          refresh: async () => videoQuestions,
          onEvent: () => {},
        },
      });

      const firstState = f.latestPendingQuestion();
      expect(firstState.title).toBe(t('mediaVideoConfirmTitle'));
      expect(firstState.questions[0].questionId).toBe('media_confirm_video');
      expect(firstState.questions[0].question).toContain('kling-v2-master');
      expect(firstState.questions[0].question).toContain('1080p');
      expect(firstState.questions[0].question).toContain('A golden retriever surfing');
      expect(firstState.questions[0].options.map(option => option.label)).toEqual([t('mediaVideoConfirmAccept')]);

      const cancelOutcome = await f.questionService.submit(
        firstState.questionId,
        { behavior: 'deny', message: 'Cancelled from mobile' },
        f.mobileOpts(firstState, 'mobile-video-cancel'),
      );
      expect(cancelOutcome).toMatchObject({
        kind: 'confirmed',
        status: 'cancelled',
        state: { status: 'cancelled', resolution: { source: 'mobile' } },
      });
      expect(await firstPromise).toMatchObject({
        behavior: ConfirmationBehavior.Deny,
        reason: MediaConfirmationReason.UserCancelled,
      });

      // Second video confirmation approved from desktop should settle mobile remote question immediately.
      const secondPromise = f.runtime.askUserInternal(videoQuestions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Video,
          isCurrent: () => true,
          refresh: async () => videoQuestions,
          onEvent: () => {},
        },
      });
      const secondState = f.latestPendingQuestion();
      const pendingMedia = f.runtime.getPendingMediaConfirmations()[0];
      expect(await f.runtime.actOnMediaConfirmation({
        requestId: pendingMedia.requestId,
        revision: 0,
        action: MediaConfirmationAction.Shown,
      })).toBe(true);
      expect(await f.runtime.actOnMediaConfirmation({
        requestId: pendingMedia.requestId,
        revision: 0,
        action: MediaConfirmationAction.Respond,
        response: {
          behavior: ConfirmationBehavior.Allow,
          answers: { [videoQuestions[0].question]: t('mediaVideoConfirmAccept') },
        },
      })).toBe(true);
      expect(await secondPromise).toMatchObject({ behavior: ConfirmationBehavior.Allow });
      expect(f.questionService.getState(secondState.questionId)?.status).toBe('answered');
    } finally {
      await f.cleanup();
    }
  });

  test('handles stale quote repricing on mobile confirm: supersedes old revision and publishes new repriced question', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    const f = await createFixture();
    try {
      const initialQuestions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const repricedQuestions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.35 } }, t);
      let refreshAttempt = 0;

      const confirmationPromise = f.runtime.askUserInternal(initialQuestions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          turnGroup: 'turn-reprice',
          isCurrent: () => true,
          refresh: async () => {
            refreshAttempt += 1;
            if (refreshAttempt === 1) throw new Error('temporary network failure');
            return repricedQuestions;
          },
          onEvent: () => {},
        },
      });

      const rev0 = f.latestPendingQuestion();
      expect(rev0.questions[0].header).toBe('');
      expect(rev0.questions[0].question).toContain('22');

      // Advance past QuoteFreshMs (120s) so confirming triggers refresh().
      vi.advanceTimersByTime(MediaConfirmationPolicy.QuoteFreshMs + 1_000);

      // First attempt fails refresh -> remote question returns to idle so mobile can retry.
      const failedRefresh = await f.questionService.submit(
        rev0.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        f.mobileOpts(rev0, 'mobile-reprice-fail'),
      );
      expect(failedRefresh.kind).toBe('known_not_applied');
      const afterFail = f.questionService.getState(rev0.questionId)!;
      expect(afterFail.status).toBe('pending');
      expect(afterFail.resolution.phase).toBe('idle');
      expect(afterFail.remoteAllowed).toBe(true);

      // Second attempt refreshes to a new price -> rev0 settles unavailable, rev1 publishes with updated price & repriced header.
      const repricedOutcome = await f.questionService.submit(
        afterFail.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        f.mobileOpts(afterFail, 'mobile-reprice-bump'),
      );
      expect(repricedOutcome.kind).toBe('known_not_applied');
      expect(f.questionService.getState(rev0.questionId)?.status).toBe('unavailable');

      const rev1 = f.latestPendingQuestion();
      expect(rev1.questionId).not.toBe(rev0.questionId);
      expect(rev1.questions[0].header).toBe(t('mediaVideoConfirmRepriced'));
      expect(rev1.questions[0].question).toContain('35');

      // Confirming rev1 succeeds cleanly.
      const finalOutcome = await f.questionService.submit(
        rev1.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        f.mobileOpts(rev1, 'mobile-reprice-confirm'),
      );
      expect(finalOutcome).toMatchObject({ kind: 'confirmed', status: 'answered' });
      expect(await confirmationPromise).toMatchObject({ behavior: ConfirmationBehavior.Allow });
    } finally {
      await f.cleanup();
    }
  });

  test('keeps confirmation alive for mobile when no desktop window is open, but denies anonymous sessions with NoRoute', async () => {
    const remoteFixture = await createFixture({ withDesktopWindow: false, anonymous: false });
    try {
      const questions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const pending = remoteFixture.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      const state = remoteFixture.latestPendingQuestion();
      const outcome = await remoteFixture.questionService.submit(
        state.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        remoteFixture.mobileOpts(state, 'mobile-headless'),
      );
      expect(outcome).toMatchObject({ kind: 'confirmed', status: 'answered' });
      expect(await pending).toMatchObject({ behavior: ConfirmationBehavior.Allow });
    } finally {
      await remoteFixture.cleanup();
    }

    const anonFixture = await createFixture({ withDesktopWindow: false, anonymous: true });
    try {
      const questions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const denied = await anonFixture.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      expect(denied).toMatchObject({
        behavior: ConfirmationBehavior.Deny,
        reason: MediaConfirmationReason.NoRoute,
      });
    } finally {
      await anonFixture.cleanup();
    }
  });

  test('approves in one tap when stale quote price is unchanged and settles expired confirmations', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    const f = await createFixture();
    try {
      const questions = imageConfirmationQuestions({ pricing: { billingUnit: 'per_image', costYuan: 0.22 } }, t);
      const unchangedPromise = f.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      const state = f.latestPendingQuestion();
      vi.advanceTimersByTime(MediaConfirmationPolicy.QuoteFreshMs + 5_000);
      const outcome = await f.questionService.submit(
        state.questionId,
        { behavior: 'allow', updatedInput: { answers: { media_confirm_image: [t('mediaVideoConfirmAccept')] } } },
        f.mobileOpts(state, 'mobile-unchanged'),
      );
      expect(outcome).toMatchObject({ kind: 'confirmed', status: 'answered' });
      expect(await unchangedPromise).toMatchObject({ behavior: ConfirmationBehavior.Allow });

      // Retention expiry settles mobile remote question to expired.
      const expiringPromise = f.runtime.askUserInternal(questions, undefined, {
        sessionKey: 'agent:main:cowork-1',
        recoverableMedia: {
          kind: MediaConfirmationKind.Image,
          isCurrent: () => true,
          refresh: async () => questions,
          onEvent: () => {},
        },
      });
      const expiringState = f.latestPendingQuestion();
      vi.advanceTimersByTime(MediaConfirmationPolicy.RetentionMs + 1_000);
      expect(await expiringPromise).toMatchObject({
        behavior: ConfirmationBehavior.Deny,
        reason: MediaConfirmationReason.NotDisplayed,
      });
      expect(f.questionService.getState(expiringState.questionId)?.status).toBe('expired');
    } finally {
      await f.cleanup();
    }
  });
});
