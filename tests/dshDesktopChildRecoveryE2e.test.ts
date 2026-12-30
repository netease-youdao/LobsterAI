import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { DshHostManager } from '../src/main/libs/dsh/dshHostManager';
import { DshRemoteTurnStatus as Status } from '../src/main/libs/dsh/dshRemoteTurnEvidence';
import { DshOpsAction } from '../src/shared/dshEngine/hostConstants';
import { child, delayed, lateSettlementFixture, params, sessionId, stamp, stopped, target } from './fixtures/dshDesktopChildRecovery';

const runtimeDir = path.resolve('vendor/dsh-runtime/current');
const hostDir = path.resolve('dsh-bundles/lobsterai-host');

test.skipIf(process.platform === 'win32' || !fs.existsSync(path.join(runtimeDir, 'lib/bin.js')))(
  'the bundled DSH host recovers live and cold child journals through RPC and persists the discard through restart',
  async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-child-e2e-'));
    const hostBundleDir = path.join(temp, 'test-host');
    fs.cpSync(hostDir, hostBundleDir, { recursive: true });
    // Only the test host has this seeder. Write through the pinned native
    // persistence layer without loading the parent or submitting any prompt.
    const late = { ...target, sessionId: 'session-late' };
    const missing = { ...target, sessionId: 'session-missing' };
    const crossTurn = { ...target, sessionId: 'session-cross-turn' };
    const live = { ...target, sessionId: 'session-live' };
    const journals = (parentSession: string, rows: typeof stopped) => {
      const childId = parentSession + '-child';
      const rebind = (_key: string, value: unknown) => value === 'child' ? childId
        : value === 'sibling' ? parentSession + '-sibling' : value === sessionId ? parentSession : value;
      return [
        { id: parentSession, rows: JSON.parse(JSON.stringify(rows.map(stamp), rebind)) },
        { id: childId, parentSession, rows: JSON.parse(JSON.stringify(child.map(stamp), rebind)) },
      ];
    };
    const [liveParent, liveChild] = journals(live.sessionId, stopped);
    const crossJournals = (id: string, delivered: boolean) => {
      const [parent, first] = journals(id, lateSettlementFixture(false).events);
      const events = delivered ? child : child.filter(event => event.type !== 'user/message');
      const sibling = { ...first, id: id + '-sibling', rows: JSON.parse(JSON.stringify(events.map(stamp),
        (_key, value) => value === sessionId ? id : value)) };
      return [parent, first, sibling];
    };
    const seedData = [...journals(sessionId, stopped), ...journals(late.sessionId, delayed), liveChild,
      ...crossJournals(crossTurn.sessionId, true), ...crossJournals(missing.sessionId, false)];
    fs.appendFileSync(path.join(hostBundleDir, 'cordis.patch.yml'),
      "\n- insert:\n    - id: test-child-seed\n      name: './plugins/test-child-seed.mjs'\n");
    fs.writeFileSync(path.join(hostBundleDir, 'plugins', 'test-child-seed.mjs'), `
      export const inject = ['agents', 'sessionPersistence'];
      export function apply(ctx) {
        ctx.on('agent/created', async ({ agent }) => {
          if (agent.id === 'session-live') {
            if (agent.session.snapshotEvents(0).some(event => event.type === 'turn/start')) return;
            for (const {type, data, surfaceOp} of ${JSON.stringify(liveParent.rows)}) {
              agent.session.append(type, data, surfaceOp ? { surfaceOp } : {});
            }
            return;
          }
          if (agent.id !== 'session-trigger') return;
          for (const {id, parentSession, rows} of ${JSON.stringify(seedData)}) {
            const handle = await ctx.sessionPersistence.create({ ...agent.session.header, id, createdAt: 1000,
              ...(parentSession ? {origin: 'subagent', parentSession} : {}) }, { inheritedEventCount: 0 });
            try { await handle.append(rows); await handle.flush(); } finally { await handle.close(); }
          }
        });
      }
    `);
    const host = new DshHostManager({ userDataDir: temp, skillsDir: path.join(temp, 'skills'), runtimeDir,
      hostBundleDir, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
    const prompts: string[] = [];
    const lastInputs: string[] = [];
    let requests = 0;
    const server = http.createServer(async (req, res) => {
      requests++;
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const lastUser = body.messages?.findLast((message: { role: string }) => message.role === 'user');
      if (lastUser) lastInputs.push(JSON.stringify(lastUser.content));
      if (body.tools?.length) prompts.push(JSON.stringify(body.messages));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const choice of [
        { index: 0, delta: { role: 'assistant', content: 'Received.' }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ]) {
        res.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: body.model, choices: [choice] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No test port');
      await host.start();
      const selection = { provider: 'mock-openai', model: 'mock-gpt' };
      const sync = () => host.syncProviders({ providers: [{ id: selection.provider, displayName: 'Mock', api: 'openai-completions',
        baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test', models: [{ id: selection.model, name: 'Mock' }] }] });
      await sync();
      const client = host.getClient();
      await client.createSession({ sessionId: 'session-trigger', cwd: temp });
      await client.createSession({ sessionId: live.sessionId, cwd: temp });
      expect(await client.callOps(DshOpsAction.InspectDesktopTurn, { ...params, sessionId: live.sessionId }))
        .toMatchObject({ canFinalizeChildren: true });
      expect(await client.callOps(DshOpsAction.CancelDesktopTurn, live))
        .toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
      expect(await client.callOps(DshOpsAction.InspectRemoteTurn, params)).toMatchObject({ hasActiveRun: true });
      expect(await client.callOps(DshOpsAction.InspectDesktopTurn, late))
        .toMatchObject({ status: Status.Interrupted, hasActiveRun: false, idleChildrenConfirmed: true });
      const crossParams = { ...params, sessionId: crossTurn.sessionId };
      const stale = { status: Status.Unknown, turn: 2, hasActiveRun: true, unknownReason: 'ambiguous_children' };
      const proof = { status: Status.Interrupted, turn: 2, lateSettlementTurn: 3, hasActiveRun: false, idleChildrenConfirmed: true };
      expect(await client.callOps(DshOpsAction.InspectRemoteTurn, crossParams)).toMatchObject(stale);
      expect(await client.callOps(DshOpsAction.InspectDesktopTurn, missing)).toMatchObject({ status: Status.Unknown });
      expect(await client.callOps(DshOpsAction.InspectDesktopTurn, crossTurn)).toMatchObject(proof);
      expect(await client.callOps(DshOpsAction.CancelDesktopTurn, target))
        .toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
      await host.stop();
      await host.start();
      await sync();
      const restarted = host.getClient();
      expect(await restarted.callOps(DshOpsAction.InspectRemoteTurn, { ...params, sessionId: live.sessionId }))
        .toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
      expect(await restarted.callOps(DshOpsAction.InspectRemoteTurn, params))
        .toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
      expect(await restarted.callOps(DshOpsAction.InspectDesktopTurn, late))
        .toMatchObject({ status: Status.Interrupted, hasActiveRun: false, idleChildrenConfirmed: true });
      expect(await restarted.callOps(DshOpsAction.InspectDesktopTurn, missing)).toMatchObject({ status: Status.Unknown });
      expect(await restarted.callOps(DshOpsAction.InspectDesktopTurn, crossTurn)).toMatchObject(proof);
      // Local recovery must leave the native journal and remote outcome untouched.
      expect(await restarted.callOps(DshOpsAction.InspectRemoteTurn, crossParams)).toMatchObject(stale);
      expect(requests).toBe(0);
      for (const id of [live.sessionId, sessionId, late.sessionId, crossTurn.sessionId]) {
        const next = { sessionId: id, requestId: 'new-' + id };
        await restarted.selectModel({ sessionId: id, ...selection });
        const accepted = await restarted.promptSession({ ...next, mode: 'queue', content: [{ type: 'text', text: next.requestId }] });
        expect(accepted).toMatchObject({ accepted: true });
        const wait = await restarted.call('session/wait', { request: { sessionId: id, timeoutMs: 15000 } });
        expect(wait).toMatchObject({ reason: 'idle' });
        const observed = await restarted.callOps(DshOpsAction.InspectRemoteTurn, next);
        expect(observed).toMatchObject({ status: Status.Succeeded, hasActiveRun: false });
        expect(prompts.at(-1)).toContain(next.requestId);
        expect(prompts.at(-1)?.match(/Original request marker/g)).toHaveLength(1);
      }
      expect(prompts).toHaveLength(4);
      expect(lastInputs.filter(input => input.includes('Original request marker'))).toEqual([]);
    } finally {
      await host.stop();
      server.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }, 120_000,
);
