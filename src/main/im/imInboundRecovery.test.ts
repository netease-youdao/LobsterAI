import { expect, test, vi } from 'vitest';

import { DshChannelState, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import type { DshImInboundHandler } from './dshImInboundHandler';
import { ImInboundRecovery } from './imInboundRecovery';

test('resumes on both startup orders, only once per connection with the configured agent', async () => {
  let ready = false;
  let enabled = true;
  const platform = RetainedImPlatform.Popo;
  const bind = vi.fn();
  const resumePending = vi.fn();
  const recovery = new ImInboundRecovery(() => ready,
    () => [{ platform, instanceId: 'bot', enabled, agentId: 'support', config: {} }], bind,
    () => ({ resumePending }) as unknown as DshImInboundHandler);
  const connect = () => recovery.status(platform, 'bot', { state: DshChannelState.Connected });
  connect();
  expect(resumePending).not.toHaveBeenCalled();
  ready = true;
  recovery.resume();
  connect();
  expect(bind).toHaveBeenCalledBefore(resumePending);
  expect(resumePending).toHaveBeenCalledTimes(1);
  expect(recovery.canResume(platform, 'bot', 'support')).toBe(true);
  expect(recovery.canResume(platform, 'bot', 'different')).toBe(false);
  expect(recovery.canResume(platform, 'another', 'support')).toBe(false);
  await Promise.resolve();
  enabled = false;
  expect(recovery.canResume(platform, 'bot', 'support')).toBe(false);
  enabled = true;
  recovery.status(platform, 'bot', { state: DshChannelState.Reconnecting });
  expect(recovery.canResume(platform, 'bot', 'support')).toBe(false);
  connect();
  expect(resumePending).toHaveBeenCalledTimes(2);
  expect(resumePending).toHaveBeenLastCalledWith(platform, 'bot');
  recovery.reset();
  expect(recovery.canResume(platform, 'bot', 'support')).toBe(false);
});
