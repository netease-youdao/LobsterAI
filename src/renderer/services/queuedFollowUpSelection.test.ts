import { describe, expect, test } from 'vitest';

import {
  type CoworkPendingSteer,
  CoworkSteerDelivery,
  CoworkSteerStatus,
} from '../../shared/cowork/steer';
import { ImageEditOperation } from '../../shared/imageEditing/types';
import { MediaTaskStatus } from '../../shared/media/constants';
import { MediaPreferenceMode, MediaSelectionMode } from '../../shared/media/defaultPolicy';
import type { CoworkMessage } from '../types/cowork';
import { activeTurnMessage, getNextTurnReason, hasUnsettledMedia, NextTurnReason, selectQueuedFollowUp } from './queuedFollowUpSelection';

const makePendingSteer = (id: string): CoworkPendingSteer => ({
  id,
  sessionId: 'session-1',
  ownerAccountKey: 'personal:6',
  accountGeneration: 1,
  text: `message-${id}`,
  status: CoworkSteerStatus.Pending,
  createdAt: 1,
  updatedAt: 1,
});

describe('selectQueuedFollowUp', () => {
  const pendingSteers = [
    makePendingSteer('steer-1'),
    makePendingSteer('steer-2'),
    makePendingSteer('steer-3'),
  ];

  test('selects only the requested queued follow-up', () => {
    expect(selectQueuedFollowUp(pendingSteers, 'steer-2')).toBe(pendingSteers[1]);
  });

  test('selects the first queued follow-up when processing the queue naturally', () => {
    expect(selectQueuedFollowUp(pendingSteers)).toBe(pendingSteers[0]);
  });

  test('does not fall back to another follow-up when the requested item no longer exists', () => {
    expect(selectQueuedFollowUp(pendingSteers, 'steer-missing')).toBeUndefined();
  });

  test('returns undefined for an empty queue', () => {
    expect(selectQueuedFollowUp([])).toBeUndefined();
  });
});

describe('steer eligibility', () => {
  const item = makePendingSteer('a');

  const image = { mode: MediaSelectionMode.Image, imageModelId: 'gpt-image-2', imagePreference: MediaPreferenceMode.Selected };
  const video = { mode: MediaSelectionMode.Video, videoModelId: 'video', videoPreference: MediaPreferenceMode.Selected };

  test.each([
    image, video, { ...image, ...video, mode: MediaSelectionMode.Auto },
    { ...image, imagePreference: MediaPreferenceMode.Inherit },
    { mode: MediaSelectionMode.Image, modelId: 'legacy' },
  ])('allows text steering with media preference %o', mediaSelection => {
    expect(getNextTurnReason({ ...item, text: '12.17日买的', mediaSelection })).toBeUndefined();
  });

  test('keeps media and capability changes queued and identifies the reason', () => {
    const attachment = { name: 'photo.png', path: '/photo.png', isImage: true };
    const imageEdit = {
      id: 'edit', createdAt: 1, operation: ImageEditOperation.Erase, regions: [],
      source: { id: 'a', rootId: 'a', sessionId: item.sessionId, title: attachment.name, filePath: attachment.path,
        width: 100, height: 100, createdAt: 1, operation: ImageEditOperation.Original },
    };
    expect(getNextTurnReason({ ...item, attachments: [{ ...attachment, imageEdit }] })).toBe(NextTurnReason.ImageEdit);
    expect(getNextTurnReason({ ...item, hasMediaReferences: true })).toBe(NextTurnReason.MediaReference);
    expect(getNextTurnReason({ ...item, selectedSkillIds: ['skill'] })).toBe(NextTurnReason.Capability);
    expect(getNextTurnReason({ ...item, kitIds: ['kit'] })).toBe(NextTurnReason.Capability);
    expect(getNextTurnReason({ ...item, skillPrompt: 'route' })).toBe(NextTurnReason.Capability);
    expect(getNextTurnReason({ ...item, attachments: [attachment] })).toBeUndefined();
  });

  test('compares the queued model to the original turn even after a steer', () => {
    const start: CoworkMessage = { type: 'user', id: 'start', timestamp: 1, content: 'start',
      metadata: { editContext: { mediaSelection: image } } };
    const messages = [start, { ...start, id: 'extra', metadata: { steer: true } }];
    const turn = activeTurnMessage({ messages, messagesOffset: 0, totalMessages: 2 });
    expect(activeTurnMessage({ messages, messagesOffset: 0, totalMessages: 5 })).toBeUndefined();
    expect(turn).toBe(start);
    expect(getNextTurnReason({ ...item, mediaSelection: { ...image, preferencesRevision: 15 } }, turn)).toBeUndefined();
    expect(getNextTurnReason({ ...item, mediaSelection: video }, turn)).toBe(NextTurnReason.ModelChange);
    expect(getNextTurnReason({ ...item, mediaSelection: { ...image, imageModelId: 'other' } }, turn)).toBe(NextTurnReason.ModelChange);
  });

  test('a terminal update releases protection for the same media task only', () => {
    const message: CoworkMessage = { type: 'tool_use', id: 'generate', timestamp: 1, content: '',
      metadata: { mediaStatusDetails: { taskId: '1', status: MediaTaskStatus.Processing } } };
    expect(hasUnsettledMedia([message])).toBe(true);
    expect(hasUnsettledMedia([message, { ...message, metadata: {
      mediaStatusDetails: { taskId: '1', status: MediaTaskStatus.Succeeded },
    } }])).toBe(false);
  });

  test('older media results use their tool call and respect a later update on the original message', () => {
    const tool: CoworkMessage = { type: 'tool_use', id: 'poll', timestamp: 1, content: '',
      metadata: { toolName: 'lobsterai_video_generate', toolUseId: 'poll' } };
    const result: CoworkMessage = { type: 'tool_result', id: 'result', timestamp: 2, content: '',
      metadata: { toolUseId: 'poll', toolResultDetails: { taskId: '12', status: MediaTaskStatus.Processing } } };
    const completed: CoworkMessage = { ...tool, id: 'original', metadata: {
      mediaStatusDetails: { taskId: 12, status: MediaTaskStatus.Succeeded },
    } };
    expect(hasUnsettledMedia([tool, result])).toBe(true);
    expect(hasUnsettledMedia([completed, tool, result])).toBe(false);
    expect(hasUnsettledMedia([completed, tool, { ...result, metadata: { ...result.metadata,
      toolResultDetails: { taskId: '123', status: MediaTaskStatus.Processing },
    } }])).toBe(true);
  });

  test('legacy sessions without a model snapshot do not trigger a stop', () => {
    const turn: CoworkMessage = { type: 'user', id: 'old', content: 'old', timestamp: 1 };
    expect(getNextTurnReason({ ...item, mediaSelection: image }, turn)).toBeUndefined();
    expect(hasUnsettledMedia([turn])).toBe(false);
  });

  test('automatic continuation skips inputs being sent or already admitted', () => {
    const next = makePendingSteer('c');
    expect(selectQueuedFollowUp([
      { ...item, delivery: CoworkSteerDelivery.Waiting },
      { ...makePendingSteer('b'), delivery: CoworkSteerDelivery.Sending },
      next,
    ])).toBe(next);
  });
});
