import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ workers: [] as any[] }));
vi.mock('worker_threads', () => ({ Worker: class extends EventEmitter {
  messages: any[] = [];
  finishTermination: (() => void) | null = null;
  terminate = vi.fn(() => new Promise<number>(resolve => { this.finishTermination = () => { this.emit('exit', 1); resolve(1); }; }));
  constructor() { super(); state.workers.push(this); }
  unref(): void {}
  postMessage(message: unknown): void { this.messages.push(message); }
} }));

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); state.workers.length = 0; });
afterEach(() => { vi.useRealTimers(); });
const snapshot = { path: '/tmp/test-remote-file', sizeBytes: '1', identity: 'test' };

describe('file snapshot worker scheduling', () => {
  it('removes only its unfinished output after actual worker termination', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-file-cancel-'));
    try {
      const { writeRemoteTemporaryInput } = await import('./remoteFileSnapshots');
      const pending = writeRemoteTemporaryInput(root, { userId: 'owner', scopeKey: 'personal' }, 'eA==', () => {}).catch(error => error);
      const current = state.workers[0], target = current.messages[0].args.target;
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, 'partial');
      const unknown = path.join(path.dirname(target), 'unknown-receipt'); fs.writeFileSync(unknown, 'retained');
      await vi.advanceTimersByTimeAsync(31000);
      expect(current.terminate).toHaveBeenCalledOnce(); expect(fs.existsSync(target)).toBe(true);
      current.finishTermination();
      expect((await pending).message).toBe('FILE_TRANSFER_BUSY');
      expect(fs.existsSync(target)).toBe(false); expect(fs.readFileSync(unknown, 'utf8')).toBe('retained');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('starts the execution watchdog only when a queued task is dispatched and fences termination', async () => {
    const { verifyRemoteFileSnapshot } = await import('./remoteFileSnapshots');
    const first = verifyRemoteFileSnapshot(snapshot, () => true).catch(error => error);
    const second = verifyRemoteFileSnapshot(snapshot, () => true);
    const previous = state.workers[0];
    expect(previous.messages).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(31000);
    expect(previous.terminate).toHaveBeenCalledOnce(); expect(state.workers).toHaveLength(1);
    previous.emit('message', { id: 1, value: 'late' });
    expect(state.workers).toHaveLength(1);
    previous.finishTermination(); await Promise.resolve();
    expect((await first).message).toBe('FILE_TRANSFER_BUSY');
    const replacement = state.workers[1]; expect(replacement.messages).toHaveLength(1);
    previous.emit('message', { id: 2, value: 'wrong-worker' });
    replacement.emit('message', { id: 2, value: 'healthy' });
    expect(await second).toBe('healthy');
  });
  it('cancels a queued context without terminating the unrelated running task', async () => {
    const { verifyRemoteFileSnapshot } = await import('./remoteFileSnapshots');
    const first = verifyRemoteFileSnapshot(snapshot, () => true);
    let allowed = true;
    const second = verifyRemoteFileSnapshot(snapshot, () => allowed).catch(error => error);
    allowed = false; await vi.advanceTimersByTimeAsync(50);
    expect((await second).message).toBe('FILE_TRANSFER_BUSY');
    expect(state.workers[0].terminate).not.toHaveBeenCalled();
    state.workers[0].emit('message', { id: 1, value: 'healthy' });
    expect(await first).toBe('healthy');
  });
});

it('preserves a revoked authorization before dispatch without spawning a worker', async () => {
  const { verifyRemoteFileSnapshot } = await import('./remoteFileSnapshots');
  let checks = 0;
  await expect(verifyRemoteFileSnapshot(snapshot, () => ++checks < 2)).rejects.toThrow('FILE_ACCESS_DENIED');
  expect(state.workers).toHaveLength(0);
});

describe('Disabled-mode write queue limits and cancellation', () => {
  const owner = { userId: 'owner', scopeKey: 'personal' };

  it('enforces the 16-job queue limit for concurrent writes in Disabled mode and releases budget', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-file-cap-jobs-'));
    try {
      const { writeRemoteTemporaryInput } = await import('./remoteFileSnapshots');
      const jobs = Array.from({ length: 20 }, () =>
        writeRemoteTemporaryInput(root, owner, 'eA==', () => {}).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, message: (error as Error).message }),
        ),
      );

      // Only the active serialized write is dispatched immediately; #17..#20 reject upfront.
      expect(state.workers).toHaveLength(1);
      expect(state.workers[0].messages).toHaveLength(1);

      // Drain all 16 admitted writes sequentially as the exclusive write lock hands off.
      for (let i = 0; i < 16; i += 1) {
        const msg = state.workers[0].messages[i];
        expect(msg).toBeDefined();
        state.workers[0].emit('message', { id: msg.id, value: msg.args.target });
        await Promise.resolve();
        await Promise.resolve();
      }

      const results = await Promise.all(jobs);
      expect(results.filter(r => r.ok)).toHaveLength(16);
      expect(results.filter(r => !r.ok).map(r => (r as { ok: false; message: string }).message)).toEqual([
        'FILE_TRANSFER_BUSY',
        'FILE_TRANSFER_BUSY',
        'FILE_TRANSFER_BUSY',
        'FILE_TRANSFER_BUSY',
      ]);

      // Queue budget must be fully released after draining.
      const followUp = writeRemoteTemporaryInput(root, owner, 'eA==', () => {});
      const lastMsg = state.workers[0].messages[16];
      expect(lastMsg).toBeDefined();
      state.workers[0].emit('message', { id: lastMsg.id, value: lastMsg.args.target });
      expect(await followUp).toBe(lastMsg.args.target);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('enforces the 32 MiB queued-byte limit for concurrent writes in Disabled mode', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-file-cap-bytes-'));
    try {
      const { writeRemoteTemporaryInput } = await import('./remoteFileSnapshots');
      // 2 MiB raw => 2,796,204 base64 chars => 5,592,408 queued bytes each (5 fit in 32 MiB, 6th overflows).
      const payload = 'A'.repeat(2_796_204);
      const jobs = Array.from({ length: 8 }, () =>
        writeRemoteTemporaryInput(root, owner, payload, () => {}).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, message: (error as Error).message }),
        ),
      );

      for (let i = 0; i < 5; i += 1) {
        const msg = state.workers[0].messages[i];
        expect(msg).toBeDefined();
        state.workers[0].emit('message', { id: msg.id, value: msg.args.target });
        await Promise.resolve();
        await Promise.resolve();
      }

      const results = await Promise.all(jobs);
      expect(results.filter(r => r.ok)).toHaveLength(5);
      expect(results.filter(r => !r.ok).map(r => (r as { ok: false; message: string }).message)).toEqual([
        'FILE_TRANSFER_BUSY',
        'FILE_TRANSFER_BUSY',
        'FILE_TRANSFER_BUSY',
      ]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('cancels a write waiting on the write lock within 50ms without terminating the active worker and frees budget', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-file-waiter-cancel-'));
    try {
      const { writeRemoteTemporaryInput } = await import('./remoteFileSnapshots');
      // Large 10M-char base64 => 20M queued bytes each, so only 1 fits alongside a small write,
      // letting us prove cancellation releases byte budget while write #1 is still running.
      const largePayload = 'A'.repeat(10_000_000);
      const first = writeRemoteTemporaryInput(root, owner, 'eA==', () => {});
      let allowed = true;
      const second = writeRemoteTemporaryInput(root, owner, largePayload, () => {
        if (!allowed) throw new Error('FILE_ACCESS_DENIED');
      }).catch(error => error);

      // While second is queued, a third 20M-byte write exceeds 32 MiB and must be rejected.
      await expect(writeRemoteTemporaryInput(root, owner, largePayload, () => {})).rejects.toThrow('FILE_TRANSFER_BUSY');

      allowed = false;
      await vi.advanceTimersByTimeAsync(50);
      expect((await second).message).toBe('FILE_TRANSFER_BUSY');
      expect(state.workers[0].terminate).not.toHaveBeenCalled();

      // Freed byte budget allows another 20M-byte write to queue immediately.
      const third = writeRemoteTemporaryInput(root, owner, largePayload, () => {});
      const firstMsg = state.workers[0].messages[0];
      state.workers[0].emit('message', { id: firstMsg.id, value: firstMsg.args.target });
      await Promise.resolve();
      await Promise.resolve();
      const thirdMsg = state.workers[0].messages[1];
      expect(thirdMsg).toBeDefined();
      state.workers[0].emit('message', { id: thirdMsg.id, value: thirdMsg.args.target });

      expect(await first).toBe(firstMsg.args.target);
      expect(await third).toBe(thirdMsg.args.target);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('expires a write waiting on the write lock after 120s queue timeout', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-file-waiter-timeout-'));
    try {
      const { writeRemoteTemporaryInput } = await import('./remoteFileSnapshots');
      // 6 serialized writes where #1..#5 each take 25s (125s total > 120s queue timeout for #6).
      const jobs = Array.from({ length: 6 }, () =>
        writeRemoteTemporaryInput(root, owner, 'eA==', () => {}).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, message: (error as Error).message }),
        ),
      );

      for (let i = 0; i < 4; i += 1) {
        await vi.advanceTimersByTimeAsync(25_000);
        const msg = state.workers[0].messages[i];
        expect(msg).toBeDefined();
        state.workers[0].emit('message', { id: msg.id, value: msg.args.target });
        await Promise.resolve();
        await Promise.resolve();
      }

      // At t=100s write #5 is active; advancing 21s crosses the 120s queue timeout for write #6.
      await vi.advanceTimersByTimeAsync(21_000);
      expect(state.workers[0].terminate).not.toHaveBeenCalled();

      // Finish write #5 cleanly; write #6 must never be dispatched.
      const fifthMsg = state.workers[0].messages[4];
      expect(fifthMsg).toBeDefined();
      state.workers[0].emit('message', { id: fifthMsg.id, value: fifthMsg.args.target });

      const results = await Promise.all(jobs);
      expect(results.slice(0, 5).every(r => r.ok)).toBe(true);
      expect(results[5]).toEqual({ ok: false, message: 'FILE_TRANSFER_BUSY' });
      expect(state.workers[0].messages).toHaveLength(5);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
