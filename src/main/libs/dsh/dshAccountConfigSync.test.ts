import { describe, expect, test, vi } from 'vitest';

import { RemoteAccountTransition } from '../../remote/remoteAccountTransition';
import { MobileRemoteAccountFence } from '../mobileRemoteAccountFence';
import { createDshAccountConfigSync } from './dshAccountConfigSync';

const success = { success: true, changed: true };
const Reason = { Settings: 'app-config-change', Models: 'server-models-updated' } as const;

describe('account-scoped DSH config refresh', () => {
  test('coalesces login writes and reads the latest settings only after the new host is ready', async () => {
    const transition = new RemoteAccountTransition();
    const stopped = Promise.withResolvers<void>();
    const configured = Promise.withResolvers<void>();
    let model = 'old';
    const apply = vi.fn(async () => ({ ...success, model }));
    const refresh = createDshAccountConfigSync(transition, apply);
    const change = transition.run(async () => {
      await stopped.promise;
      // Bootstrap must be able to configure the new host inside its own transition.
      await configured.promise;
    });
    const settings = refresh(Reason.Settings);
    await Promise.resolve();
    stopped.resolve();
    const models = refresh(Reason.Models);
    model = 'new';
    await Promise.resolve();
    const latest = refresh(Reason.Settings);
    expect(apply).not.toHaveBeenCalled();
    configured.resolve();
    await change;
    await expect(Promise.all([settings, models, latest])).resolves.toEqual(
      Array(3).fill({ ...success, model: 'new' }),
    );
    expect(apply).toHaveBeenCalledOnce();
  });

  test('follows a replacement account while waiting and discards stale work during async preparation', async () => {
    const transition = new RemoteAccountTransition();
    const preparing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const published: string[] = [];
    let account = 'a';
    const refresh = createDshAccountConfigSync(transition, async () => {
      const current = transition.capture();
      const snapshot = account;
      preparing.resolve();
      await release.promise;
      if (!current()) return { success: false, changed: false, error: 'superseded' };
      published.push(snapshot);
      return success;
    });
    const first = refresh(Reason.Models);
    await preparing.promise;
    await transition.run(async () => { account = 'b'; });
    const waiting = Promise.withResolvers<void>();
    const switched = transition.run(async () => { await waiting.promise; account = 'c'; });
    release.resolve();
    const next = refresh(Reason.Settings);
    await Promise.resolve();
    expect(published).toEqual([]);
    waiting.resolve();
    await switched;
    await expect(Promise.all([first, next])).resolves.toEqual([success, success]);
    expect(published).toEqual(['c']);
  });

  test('does not lose a settings update arriving after a snapshot was taken', async () => {
    const transition = new RemoteAccountTransition();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const apply = vi.fn(async () => { started.resolve(); await release.promise; return success; });
    const refresh = createDshAccountConfigSync(transition, apply);
    const first = refresh(Reason.Models);
    await started.promise;
    const second = refresh(Reason.Settings);
    release.resolve();
    await Promise.all([first, second]);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  test('a startup settings write cannot supersede team MCP restoration', async () => {
    const transition = new RemoteAccountTransition();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const apply = vi.fn(async (_reason: string) => success).mockImplementationOnce(async () => {
      started.resolve();
      await gate.promise;
      return success;
    });
    const refresh = createDshAccountConfigSync(transition, apply);
    const restoring = refresh('team-mcp-change');
    await started.promise;
    const settings = refresh(Reason.Settings);
    await transition.wait();
    const models = refresh(Reason.Models);
    expect(apply).toHaveBeenCalledOnce();
    gate.resolve();
    await expect(Promise.all([restoring, settings, models])).resolves.toEqual([success, success, success]);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  test('a new account never waits for writes queued behind the previous account', async () => {
    const transition = new RemoteAccountTransition();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const refresh = createDshAccountConfigSync(transition, vi.fn()
      .mockImplementationOnce(async () => {
        started.resolve();
        await gate.promise;
        return success;
      }).mockResolvedValue(success));
    const old = refresh(Reason.Models);
    await started.promise;
    const queued = refresh(Reason.Settings);
    await transition.wait();
    await transition.run(async () => {});
    await expect(refresh('team-mcp-change')).resolves.toEqual(success);
    gate.resolve();
    await expect(Promise.all([old, queued])).resolves.toEqual([success, success]);
  });

  test('a failed write releases queued updates without hiding the failure', async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const refresh = createDshAccountConfigSync(new RemoteAccountTransition(), vi.fn()
      .mockImplementationOnce(async () => {
        started.resolve();
        await gate.promise;
        throw new Error('host unavailable');
      }).mockResolvedValue(success));
    const first = refresh(Reason.Settings);
    await started.promise;
    const next = refresh('team-mcp-change');
    gate.resolve();
    await expect(first).rejects.toThrow('host unavailable');
    await expect(next).resolves.toEqual(success);
  });

  test('collects fresh state once if bootstrap supersedes a full refresh', async () => {
    const stale = { success: false, superseded: true };
    const apply = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(success).mockResolvedValue(stale);
    const refresh = createDshAccountConfigSync(new RemoteAccountTransition(), apply);
    await expect(refresh('team-mcp-change')).resolves.toEqual(success);
    expect(apply).toHaveBeenCalledTimes(2);
    await expect(refresh(Reason.Settings)).rejects.toThrow('DSH configuration sync failed');
    expect(apply).toHaveBeenCalledTimes(4);
  });

  test('keeps a failed transition closed and lets recovery and real sync failures reach the caller', async () => {
    const transition = new RemoteAccountTransition();
    const fence = new MobileRemoteAccountFence(transition);
    const apply = vi.fn().mockResolvedValueOnce({ success: false, changed: false, error: 'host unavailable' })
      .mockResolvedValue(success);
    const refresh = createDshAccountConfigSync(transition, apply);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fence.change(vi.fn().mockRejectedValueOnce(new Error('stop failed')).mockResolvedValue(undefined));
      await expect(refresh(Reason.Settings)).rejects.toThrow('stop failed');
      expect(apply).not.toHaveBeenCalled();
      await fence.retry();
      await expect(refresh(Reason.Models)).rejects.toThrow('host unavailable');
      await expect(refresh(Reason.Settings)).resolves.toEqual(success);
    } finally {
      fence.dispose();
      warn.mockRestore();
    }
  });
});
