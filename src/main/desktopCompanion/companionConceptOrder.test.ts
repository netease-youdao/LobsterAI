import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { MediaTaskStatus } from '../../shared/media/constants';
import { SkinToolAction } from '../../shared/skin/constants';
import { MediaTaskStore } from '../libs/mediaTaskStore';
import { SkinRuntimeController } from '../skins/skinRuntimeController';
import { ConceptStage, lookupConceptTask } from './companionConceptOrder';
import { installedCompanionPortraitKit } from './companionPortraitKit';
import { ConceptDecision, type ConceptReview } from './companionPortraitReview';

const scope = { ownerAccountKey: 'account', serverBaseUrl: 'https://example.org' };
let db: Database.Database;
afterEach(() => db.close());

function fixture() {
  db = new Database(':memory:');
  const review = vi.fn<() => Promise<ConceptReview>>();
  const rows = vi.fn<() => Array<{ metadata: Record<string, unknown> }>>(() => []);
  const kv = new Map();
  const media = new MediaTaskStore(kv);
  const runtime = () => new SkinRuntimeController({ db, rootDir: os.tmpdir(), getInstalledKits: () => ({ [CompanionPortrait.KitId]: installedCompanionPortraitKit() }),
    getParentSessionId: () => null, resolveSessionId: id => id, resolveMediaSelection: () => undefined,
    reviewConcept: review, lookupConceptTask: (id, state) => lookupConceptTask(id, state, media, scope, rows) });
  const active = runtime();
  active.prepareTurn({ sessionId: 'chat', mediaGenerationEntitled: true, kitIds: [CompanionPortrait.KitId] });
  return { active, runtime, media, review, rows };
}

const callTool = (runtime: SkinRuntimeController, action: string, sourcePath?: string) =>
  runtime.handleToolRequest({ context: { sessionKey: 'chat', toolCallId: 'manage' }, args: { action, sourcePath } });
const status = async (runtime: SkinRuntimeController) => (await callTool(runtime, SkinToolAction.Status)).details;
const order = (runtime: SkinRuntimeController, id: string) => runtime.imageOrder('chat', PortraitAsset.Concept, id);

test('a revision in the same turn can replace a saved concept once, and only its own reviewed output unlocks animation', async () => {
  const { active, runtime, review } = fixture();
  const first = await order(active, 'original');
  active.confirmImageOrder('chat', first, 'turn', scope);
  active.observeConceptTask('chat', first, { taskId: 11, status: MediaTaskStatus.Processing });
  const next = await order(active, 'next');
  expect(() => active.confirmImageOrder('chat', next, 'continue', scope)).toThrow('11');
  const old = path.resolve('old.png');
  active.records.record(first, '11', [{ filePath: old }]);
  expect(await status(active)).toMatchObject({ stage: ConceptStage.Ready, sourcePath: old });
  review.mockResolvedValueOnce({ decision: ConceptDecision.Revise, feedback: 'Q版一些' });
  expect((await callTool(active, SkinToolAction.ReviewCompanionConcept, old)).details).toMatchObject({ stage: ConceptStage.Revise, feedback: 'Q版一些' });
  const restarted = runtime();
  expect((await callTool(restarted, SkinToolAction.ReviewCompanionConcept, old)).details?.stage).toBe(ConceptStage.Revise);
  expect(review).toHaveBeenCalledTimes(1);
  restarted.confirmImageOrder('chat', next, 'turn', scope);
  expect(() => restarted.confirmImageOrder('chat', next, 'turn', scope)).toThrow();
  restarted.observeConceptTask('chat', first, { taskId: 11, status: MediaTaskStatus.Failed });
  expect((await status(restarted))?.stage).toBe(ConceptStage.Pending);
  const current = path.resolve('new.png');
  restarted.records.record(next, '12', [{ filePath: current }]);
  expect((await callTool(restarted, SkinToolAction.ReviewCompanionConcept, old)).isError).toBe(true);
  review.mockResolvedValueOnce({ decision: ConceptDecision.Deferred }).mockResolvedValueOnce({ decision: ConceptDecision.Approve });
  await callTool(restarted, SkinToolAction.ReviewCompanionConcept, current);
  expect((await status(restarted))?.stage).toBe(ConceptStage.Ready);
  await callTool(restarted, SkinToolAction.ReviewCompanionConcept, current);
  expect(await status(runtime())).toMatchObject({ stage: ConceptStage.Approved, sourcePath: current });
});

test('a legacy rejected concept resumes from its own task card and requires one explicit new charge', async () => {
  const { active, runtime, rows, review } = fixture();
  const state = active.companionState('chat')!;
  state.conceptOrder = { turnId: 'previous', callId: 'legacy' };
  active.records.save('chat', state);
  rows.mockReturnValue([{ metadata: { toolUseId: 'legacy', mediaStatusDetails: { taskId: '1140', generationStatus: MediaTaskStatus.Failed, errorMessage: 'Input rejected' } } }]);
  const restarted = runtime();
  const replacement = await order(restarted, 'replacement');
  expect(await status(restarted)).toMatchObject({ stage: ConceptStage.Retry, taskId: '1140', reason: 'Input rejected' });
  await callTool(restarted, SkinToolAction.ReviewCompanionConcept, path.resolve('older.png'));
  expect(review).not.toHaveBeenCalled();
  expect(() => restarted.confirmImageOrder('chat', replacement, 'continue', scope)).toThrow();
  expect(restarted.conceptRetryRevision('chat', replacement)).toBe('legacy');
  restarted.confirmImageOrder('chat', replacement, 'continue', scope, 'legacy');
  rows.mockReturnValue([]);
  expect(() => restarted.confirmImageOrder('chat', replacement, 'continue', scope, 'legacy')).toThrow();
  restarted.handleRuntimeError('chat');
  expect((await status(runtime()))?.stage).toBe(ConceptStage.Pending);
});

test('an unacknowledged durable order survives restart; rejection or account changes never authorize an automatic replacement', async () => {
  const { active, runtime, media, rows } = fixture();
  const origin = await order(active, 'uncertain');
  active.confirmImageOrder('chat', origin, 'turn', scope);
  const intent = media.beginIntent({ ...scope, callKey: 'chat:uncertain', sessionId: 'chat', mediaType: 'image',
    model: 'model', toolCallId: 'uncertain', designAsset: origin, requestBody: '{}' });
  const resumed = runtime();
  const replacement = await order(resumed, 'another-call');
  expect(await status(resumed)).toMatchObject({ stage: ConceptStage.Pending });
  expect(() => resumed.confirmImageOrder('chat', replacement, 'next-turn', scope, 'uncertain')).toThrow();
  const state = resumed.companionState('chat')!;
  expect(lookupConceptTask('chat', state, media, { ...scope, serverBaseUrl: 'https://other.example' }, rows)).toEqual({ unavailable: true });
  media.saveIntent({ ...intent, rejected: true });
  expect((await status(resumed))?.stage).toBe(ConceptStage.Retry);
  expect(() => resumed.confirmImageOrder('chat', replacement, 'next-turn', scope)).toThrow();
});
