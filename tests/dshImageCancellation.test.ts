import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

const runtime = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai');
const entry = (name: string) => path.join(runtime, name, 'lib/index.js');
const input = {
  data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWP4z8DwH4QZYAwAR8oH+Xm0fdIAAAAASUVORK5CYII=', 'base64'),
  mediaType: 'image/png',
};

async function createStore(home: string, normalizedImageMaxDimension = 8192) {
  const { Context } = await import(pathToFileURL(entry('cordis')).href);
  const { LocalAttachmentStore } = await import(pathToFileURL(entry('dsh-attachment-local')).href);
  return new LocalAttachmentStore(new Context(), { dshHome: home, imageCompressionConcurrency: 1, normalizedImageMaxDimension });
}

describe.skipIf(!existsSync(entry('dsh-attachment-local')))('embedded DSH image cancellation', () => {
  test('queued reads cancel immediately without releasing an occupied slot or starving the next read', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'image-queue-'));
    const gate = Promise.withResolvers<void>();
    try {
      const store = await createStore(home);
      const queue = store.compression;
      const active = queue.run(() => gate.promise);
      const ctrl = new AbortController();
      const phase = vi.fn();
      const pending = store.saveImage(input, { signal: ctrl.signal, phase });
      const started = vi.fn();
      const next = queue.run(started);
      const stopped = new Error('cancelled while queued');
      ctrl.abort(stopped);
      await expect(pending).rejects.toBe(stopped);
      expect(phase.mock.calls).toEqual([['queue']]);
      expect(queue.waiting).toHaveLength(1);
      expect(queue.active).toBe(1);
      expect(started).not.toHaveBeenCalled();
      gate.resolve();
      await Promise.all([active, next]);
      expect(started).toHaveBeenCalledTimes(1);
      expect(queue.active).toBe(0);
    } finally {
      gate.resolve();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(['decode', 'encode', 'verify', 'save'])('abort at %s publishes no file and the next read succeeds', async blocked => {
    const home = mkdtempSync(path.join(tmpdir(), 'image-abort-'));
    try {
      // Force the 2x2 input through a native resize and verification.
      const store = await createStore(home, 1);
      const controller = new AbortController();
      const signal = controller.signal;
      const phases: string[] = [];
      const stopped = new Error('image read cancelled');
      const pending = store.saveImage(input, {
        signal,
        phase(stage: string) {
          signal.throwIfAborted();
          phases.push(stage);
          if (stage === blocked) controller.abort(stopped);
        },
      });
      await expect(pending).rejects.toBe(stopped);
      expect(phases[phases.length - 1]).toBe(blocked);
      expect(store.compression.active).toBe(0);
      const files = readdirSync(home, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
      expect(files).toHaveLength(0);
      const ref = await store.saveImage(input);
      expect(await store.readImage(ref)).toMatchObject({ ref: { width: 1, height: 1 } });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('cancelling an in-flight operation does not give its slot to another native operation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'image-active-'));
    const gate = Promise.withResolvers<void>();
    try {
      const { compression } = await createStore(home);
      const controller = new AbortController();
      const first = compression.run(async () => {
        await gate.promise;
        controller.signal.throwIfAborted();
      }, controller.signal);
      await setImmediate();
      const second = vi.fn();
      const waiting = compression.run(second);
      controller.abort();
      await setImmediate();
      expect(second).not.toHaveBeenCalled();
      gate.resolve();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      await waiting;
      expect(second).toHaveBeenCalledOnce();
    } finally {
      gate.resolve();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
