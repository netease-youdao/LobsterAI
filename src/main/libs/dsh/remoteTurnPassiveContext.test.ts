import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

const remoteTurnModule = pathToFileURL(
  `${process.cwd()}/dsh-bundles/lobsterai-host/plugins/remote-turn.mjs`,
).href;

test('treats current and legacy progress reminders as passive desktop context', async () => {
  const { inspectRemoteTurn } = await import(remoteTurnModule);
  for (const kind of ['repeat-tool-reminder', 'latest-reminder']) {
    const reminder = {
      id: `${kind}-message`,
      role: 'user',
      source: { kind, form: 'notice', summary: 'Review edit progress' },
      content: [{ type: 'text', text: 'Review the requested deliverable.' }],
    };
    const prompt = {
      id: `${kind}-prompt`,
      role: 'user',
      source: { kind: 'user', rpcId: `${kind}-request` },
      content: [{ type: 'text', text: 'Create the presentation.' }],
    };
    const events = [
      { seq: 1, type: 'plugin:lobsterai/passive-context', ignorable: true, data: { id: reminder.id, kind } },
      { seq: 2, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 0, inserted: [reminder] } },
      { seq: 3, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [prompt] } },
      { seq: 4, type: 'turn/start', data: { turn: 1 } },
      { seq: 5, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 1, inserted: [] } },
      { seq: 6, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 7, type: 'user/message', data: reminder },
      { seq: 8, type: 'user/message', data: prompt },
      { seq: 9, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];

    expect(inspectRemoteTurn(events, 0, prompt.source.rpcId, undefined, undefined, undefined, true)).toMatchObject({
      status: 'succeeded',
      accepted: true,
      hasActiveRun: false,
    });
  }
});
