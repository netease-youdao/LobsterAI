import { describe, expect, test, vi } from 'vitest';

import { StagedAttachmentKind } from '../../../shared/attachments/constants';
import { CoworkSteerRejectReason, CoworkSteerStatus } from '../../../shared/cowork/steer';
import type { CoworkAttachmentStageService } from '../attachments/coworkAttachmentStageService';
import type { DshTypertClient } from '../dsh/dshTypertClient';
import { DshTurnSteers } from './dshTurnSteers';

function setup() {
  const steers = new DshTurnSteers();
  const prompt = vi.fn(async () => ({ accepted: true }));
  const client = { promptSession: prompt } as unknown as DshTypertClient;
  const controller = new AbortController();
  const commit = vi.fn(() => 'user-1');
  const followWake = vi.fn(async () => {});
  const options = {
    sessionId: 'native',
    clientSteerId: 'queued',
    requestId: 'rpc',
    parts: [{ type: 'text' as const, text: 'new direction' }],
    client, ready: async () => client, signal: controller.signal,
    canSubmit: () => true, isCurrent: () => true, commit, followWake,
  };
  return { steers, options, prompt, commit, followWake, controller };
}

describe('DSH turn steers', () => {
  test('deduplicates repeat clicks and consumes only the matching native user message', async () => {
    const { steers, options, prompt, commit } = setup();
    const pending = steers.submit(options);
    expect(steers.submit(options)).toBe(pending);
    expect(await pending).toMatchObject({ status: CoworkSteerStatus.Accepted, awaitingStep: true });
    expect(steers.consume('queued')).toBeUndefined();
    expect(commit).not.toHaveBeenCalled();
    expect(steers.consume('rpc')).toBe('user-1');
    expect(steers.consume('rpc')).toBeUndefined();
    await steers.submit(options);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  test('a durable message preceding a failed response wins and includes the resolved attachment', async () => {
    const { steers, options, prompt, commit } = setup();
    const parts = [{ type: 'file', receiptId: 'receipt' }];
    const persistedRefs = [{ name: 'demo.pdf' }];
    const discardMany = vi.fn();
    const stageService = {
      resolveForDshPrompt: async () => ({ parts, persistedRefs, consumedStageIds: ['file-1'] }),
      discardMany,
    } as unknown as CoworkAttachmentStageService;
    prompt.mockImplementationOnce(async () => {
      steers.consume(options.requestId);
      throw new Error('Response lost');
    });
    const response = await steers.submit({
      ...options, stageService,
      content: { stagedAttachments: [{ name: 'demo.pdf', stageId: 'file-1', kind: StagedAttachmentKind.File }] },
    });
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
      content: [...options.parts, ...parts], mode: 'steer', requestId: 'rpc',
    }), expect.any(Function));
    expect(response).toEqual({ status: CoworkSteerStatus.Accepted, success: true, clientSteerId: 'queued' });
    expect(commit).toHaveBeenCalledExactlyOnceWith({ dshAttachments: persistedRefs });
    expect(discardMany).toHaveBeenCalledExactlyOnceWith(['file-1']);
  });

  test('checks for a closed turn again after file staging without discarding the unsent file', async () => {
    const { steers, options, prompt, controller } = setup();
    const discardMany = vi.fn();
    const stageService = {
      resolveForDshPrompt: async () => {
        controller.abort();
        return { parts: [], consumedStageIds: ['pending'] };
      },
      discardMany,
    } as unknown as CoworkAttachmentStageService;
    const response = await steers.submit({
      ...options, stageService,
      content: { stagedAttachments: [{ name: 'demo.pdf', stageId: 'pending', kind: StagedAttachmentKind.File }] },
    });
    expect(response.reason).toBe(CoworkSteerRejectReason.NoActiveTurn);
    expect(prompt).not.toHaveBeenCalled();
    expect(discardMany).not.toHaveBeenCalled();
    expect(steers.consume('rpc')).toBeUndefined();
  });

  test('follows a wake only when the turn finished naturally during admission', async () => {
    const { steers, options, followWake, controller, prompt } = setup();
    prompt.mockImplementationOnce(async () => {
      options.isCurrent = () => false;
      return { accepted: true };
    });
    await steers.submit(options);
    expect(followWake).toHaveBeenCalledExactlyOnceWith('user-1');
    prompt.mockImplementationOnce(async () => {
      controller.abort();
      return { accepted: true };
    });
    await steers.submit({ ...options, requestId: 'rpc-2' });
    expect(followWake).toHaveBeenCalledTimes(1);
  });
});
