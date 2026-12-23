import { expect, test } from 'vitest';

import { MediaConfirmationReason } from '../../shared/media/confirmation';
import { AskUserBridge } from './askUserBridge';

test.each(['lobsterai_video_generate', 'lobsterai_image_generate'])('aborting %s interrupts its pending confirmation and cannot submit', async () => {
  const bridge = new AskUserBridge();
  let shown!: () => void;
  const published = new Promise<void>(resolve => { shown = resolve; });
  bridge.onAskUser(() => shown());

  const controller = new AbortController();
  const decision = bridge.askUserInternal(
    [{ question: 'Confirm?', options: [{ label: 'Generate' }] }],
    undefined,
    {
      sessionKey: 'session',
      recoverableMedia: {
        isCurrent: () => true,
        refresh: async () => [],
        onEvent: () => {},
        signal: controller.signal,
      },
    },
  );

  try {
    await published;
    controller.abort();
    expect(await decision).toMatchObject({ reason: MediaConfirmationReason.Interrupted });
    expect(bridge.getPendingMediaConfirmations()).toEqual([]);
  } finally {
    bridge.dispose();
  }
});
