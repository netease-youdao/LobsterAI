import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

const plugin = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-model.mjs')).href);

test('only an exclusive contiguous journal can prove a previous desktop model operation never reached the host', async () => {
  const request = { sessionId: 'native', operationId: 'lost', targetHash: 'a'.repeat(64) };
  const events: object[] = [];
  const state: { tornTruncateTo?: number } = {};
  const handle = { id: request.sessionId, access: 'write', state, inheritedEventCount: 0, read: async () => ({ events }), close: vi.fn() };
  const open = vi.fn(async () => handle);
  const ctx = { get: (key: string) => ({
    sessions: { get: () => undefined }, sessionPersistence: { open },
  })[key] };
  const inspect = () => plugin.inspectModelOperation(ctx, request, true);
  expect((await inspect()).knownNotApplied).toBeFalsy();
  events.push({ seq: 1 });
  expect((await inspect()).knownNotApplied).toBeFalsy();
  events.unshift({ seq: 0 });
  expect((await plugin.inspectModelOperation(ctx, request)).knownNotApplied).toBeFalsy();
  expect(await inspect()).toMatchObject({ matched: false, knownNotApplied: true });
  expect(open).toHaveBeenLastCalledWith(request.sessionId, 'write');
  state.tornTruncateTo = 120;
  expect((await inspect()).knownNotApplied).toBeFalsy();
  delete state.tornTruncateTo;
  handle.access = 'read';
  expect((await inspect()).knownNotApplied).toBeFalsy();
  handle.access = 'write';
  events.push({ seq: 2, type: 'plugin:lobsterai/remote-model', ignorable: true, data: { ...request, phase: 'pending' } });
  expect((await inspect()).knownNotApplied).toBeFalsy();
  handle.inheritedEventCount = 3;
  expect((await inspect()).knownNotApplied).toBeFalsy();
  expect(handle.close).toHaveBeenCalledTimes(8);
});

test('a lost native acknowledgement recovers the flushed original selection across restart without selecting twice', async () => {
  const log: object[] = [];
  let persisted: object[] = [];
  let live = true;
  const session = { inheritedEventCount: 0, snapshotEvents: (from: number) => log.slice(from) };
  const selected = { provider: 'provider', model: 'model', reasoningEffort: 'high' };
  const selectModel = vi.fn(async () => ({ selected }));
  const ctx = { get: (key: string) => ({
    sessions: { get: () => live ? session : null, flush: async () => { persisted = [...log]; return true; } },
    sessionController: { selectModel }, llm: { resolveCallConfig: async () => selected },
    sessionPersistence: { open: async () => ({ inheritedEventCount: 0, read: async () => ({ events: persisted }), close: async () => {} }) },
  })[key] };
  const append = (_session: unknown, type: string, data: unknown) => log.push({ type, data, ignorable: true });
  const request = { sessionId: 'native', operationId: 'op', targetHash: 'a'.repeat(64), selection: selected };
  await plugin.applyModelOperation(ctx, request, append);
  live = false;
  expect(await plugin.inspectModelOperation(ctx, request)).toMatchObject({ matched: true });
  expect(await plugin.inspectModelOperation(ctx, { ...request, operationId: 'different' })).toMatchObject({ matched: false });
  await expect(plugin.applyModelOperation(ctx, { ...request, targetHash: 'b'.repeat(64) }, append)).rejects.toThrow('mismatch');
  await plugin.applyModelOperation(ctx, request, append);
  expect(selectModel).toHaveBeenCalledOnce();
});

test('only a durable refusal before selection proves the operation had no effect', async () => {
  const log: object[] = [];
  const session = { inheritedEventCount: 0, snapshotEvents: () => log };
  const selectModel = vi.fn(async () => { throw new Error('lost after dispatch'); });
  const resolveCallConfig = vi.fn(async () => {});
  const ctx = { get: (key: string) => ({
    sessions: { get: () => session, flush: async () => true }, sessionController: { selectModel },
    llm: { resolveCallConfig },
  })[key] };
  const request = { sessionId: 'native', operationId: 'one', targetHash: 'c'.repeat(64), selection: { provider: 'p', model: 'm' } };
  const append = (_session: unknown, type: string, data: unknown) => log.push({ type, data, ignorable: true });
  resolveCallConfig.mockRejectedValueOnce(new Error('model unavailable'));
  expect(await plugin.applyModelOperation(ctx, request, append)).toMatchObject({ matched: false, knownNotApplied: true });
  expect(await plugin.inspectModelOperation(ctx, request)).toMatchObject({ matched: false, knownNotApplied: true });
  expect(selectModel).not.toHaveBeenCalled();

  const later = { ...request, operationId: 'two' };
  await expect(plugin.applyModelOperation(ctx, later, append)).rejects.toThrow('lost after dispatch');
  expect(await plugin.applyModelOperation(ctx, later, append)).toMatchObject({ matched: false, knownNotApplied: false });
  expect(selectModel).toHaveBeenCalledOnce();
});
