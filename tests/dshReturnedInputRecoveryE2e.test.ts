import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { CoworkStore } from '../src/main/coworkStore';
import { t } from '../src/main/i18n';
import { DshImInboundHandler, type DshImInboundHandlerDeps } from '../src/main/im/dshImInboundHandler';
import { buildMappingPlatform } from '../src/main/im/imConversationRoute';
import { IMStore } from '../src/main/im/imStore';
import { DshRuntimeAdapter } from '../src/main/libs/agentEngine/dshRuntimeAdapter';
import { CoworkRuntimeDiagnosticEvent } from '../src/main/libs/agentEngine/types';
import { reserveCoworkInput } from '../src/main/libs/cowork/coworkSubmissionService';
import { DshHostManager } from '../src/main/libs/dsh/dshHostManager';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnStatus } from '../src/main/libs/dsh/dshRemoteTurnEvidence';
import { executeDshScheduledTask } from '../src/main/libs/dsh/dshScheduledTurn';
import { DshChildEvent } from '../src/main/libs/dsh/dshSubagentHistory';
import { automationSessionOptions, imAutomationSourceId, prepareAutomationTurn, scheduledAutomationSourceId } from '../src/main/remote/automationOwnership';
import { mobileRequestId, payloadHash } from '../src/main/remote/canonical';
import { RemoteInboxState } from '../src/main/remote/legacyRunEvidence';
import type { InboxEntry } from '../src/main/remote/remoteBridge';
import { LocalDispatchOrigin, LocalDispatchPhase } from '../src/main/remote/remoteStore';
import { SessionCommandService } from '../src/main/remote/sessionCommandService';
import { SessionDeletionService } from '../src/main/remote/sessionDeletionService';
import { LobsterScheduler } from '../src/main/scheduledTask/lobsterScheduler';
import { SqliteStore } from '../src/main/sqliteStore';
import { DeliveryMode, PayloadKind, RunDeliveryStatus, ScheduleKind, SessionTarget, WakeMode } from '../src/scheduledTask/constants';
import { AgentId } from '../src/shared/agent/constants';
import { CoworkSessionStatusValue } from '../src/shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, RetainedImPlatform } from '../src/shared/dshEngine/hostConstants';
import { ImPeerKind } from '../src/shared/platform';
import { RemoteCommandKind, RemoteRunStatus } from '../src/shared/remote/constants';
import { RemoteEnvironment } from '../src/shared/remote/environment';
import { abort, end, fixture as childJournal, input as childInput, queue, remoteTurnOperation, sessionId as childSessionId, stamp, start, stopped, stoppedWithoutReply } from './fixtures/dshDesktopChildRecovery';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

const runtimeDir = path.resolve('vendor/dsh-runtime/current');
const owner = { userId: '12001', scopeKey: 'personal' };
const route = RemoteEnvironment.Test;
const selection = { provider: 'mock-openai', model: 'mock-gpt' };
const staleMarker = 'DO-NOT-REPLAY-';
const cases = [
  { name: 'desktop', origin: LocalDispatchOrigin.Local },
  { name: 'im', origin: LocalDispatchOrigin.Im },
  { name: 'cron', origin: LocalDispatchOrigin.Cron },
  { name: 'phone-desktop-stop', origin: LocalDispatchOrigin.Mobile },
  { name: 'phone-remote-stop', origin: LocalDispatchOrigin.Mobile, remoteStop: true },
  { name: 'phone-queued', origin: LocalDispatchOrigin.Mobile, remoteStop: true, queued: true },
  { name: 'phone-delete', origin: LocalDispatchOrigin.Mobile, deleteOnly: true },
  { name: 'im-successor', origin: LocalDispatchOrigin.Im, successor: true },
] satisfies Array<{ name: string; origin: string; remoteStop?: boolean; successor?: boolean; deleteOnly?: boolean; queued?: boolean }>;

function reserveMobileCommand(store: CoworkStore, id: string, runId: string, text: string) {
  const { remote } = store;
  const commandId = 'send-' + runId;
  const request = { commandId, type: RemoteCommandKind.SendMessage, payload: { text } };
  const operation = { owner, commandId, requestHash: payloadHash(request), sessionId: id, runId,
    phase: RemoteInboxState.Executing, inboxKey: 'inbox:' + commandId };
  remote.transaction(() => {
    remote.bindRemote(id, 'phone-' + id, 'test-desktop');
    remote.beginRun(id, runId, commandId);
    remote.put('syncRunTarget:' + runId, route);
    remote.put(operation.inboxKey, {
      owner, localSessionId: id, remoteSessionId: 'phone-' + id, runId, state: operation.phase, result: null, targetId: route,
      command: { commandId, runId, type: request.type, request, requestHash: operation.requestHash,
        claimId: 'test-claim', claimToken: 'test-permit', claimUntil: '2099-01-01T00:00:00Z' },
    });
    remote.recordCommittedExecution(commandId, operation, {
      version: 1, sequence: 1, operationId: commandId, operationDigest: payloadHash(operation),
      previousDigest: '0'.repeat(64), recordDigest: 'a'.repeat(64), identityDigest: 'b'.repeat(64),
    });
  });
  return remote.get<InboxEntry>(operation.inboxKey)!;
}

function seedRun(store: CoworkStore, cwd: string, scenario: typeof cases[number], nativeId = 'session-' + scenario.name) {
  const { remote } = store;
  const { name, origin, remoteStop, successor } = scenario;
  const source = origin === LocalDispatchOrigin.Im ? imAutomationSourceId('popo', name)
    : origin === LocalDispatchOrigin.Cron ? scheduledAutomationSourceId(name) : undefined;
  if (source) remote.bindSource(source, owner);
  const id = origin === LocalDispatchOrigin.Cron
    ? store.prepareScheduledTaskSession({ taskId: name, agentId: AgentId.Main, title: name, cwd })
    : store.createSession(name, cwd, '', 'local', [], AgentId.Main, '', source ? automationSessionOptions(store, source) : { owner }).id;
  const runId = 'run-' + name;
  const requestId = origin === LocalDispatchOrigin.Mobile ? mobileRequestId(runId) : 'request-' + name;
  const prompt = staleMarker + id;
  store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + nativeId, status: CoworkSessionStatusValue.Running });
  store.addMessage(id, { type: 'user', content: prompt, metadata: { requestId, remoteRunId: runId } });
  if (source) {
    const turn = prepareAutomationTurn(store, id, source);
    remote.beginRun(id, runId);
    turn.localTurnEvidence!.beforeDispatch(nativeId, requestId);
  } else if (origin === LocalDispatchOrigin.Mobile) {
    reserveMobileCommand(store, id, runId, prompt);
    remote.markExecutionDispatch(id, runId);
    remote.markRunDispatched(id);
    remote.put('gatewayRun:' + id, { gatewayBootId: DSH_REMOTE_BINDING_VERSION, sessionKey: nativeId, runId: requestId, remoteRunId: runId });
  } else {
    remote.beginRun(id, runId);
    remote.prepareLocalDispatch(id, { prompt });
    remote.markExecutionDispatch(id, runId);
    remote.markRunDispatched(id);
    remote.put('gatewayRun:' + id, { gatewayBootId: DSH_REMOTE_BINDING_VERSION, sessionKey: nativeId,
      runId: requestId, remoteRunId: runId, transportStarted: true });
  }
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  if (remoteStop) remote.put('pendingRunStop:' + id, { owner, runId, targetId: route });
  // A legacy desktop stop has neither a stopId nor a startedAt timestamp.
  else if (!scenario.deleteOnly) remote.put('desktopStop:' + id, { owner, route, requestId, nativeId, runId });

  const item = { id: 'claim-' + name, role: 'user', source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: prompt }] };
  const events = scenario.queued ? [queue([item])] : [start(1), end(1), queue([item]), start(2), queue([], 1), queue([item]), abort];
  if (successor) events.push(queue([{ ...item, id: 'other-input', source: { kind: 'user', rpcId: 'other-request' } }], 0, 'next-turn', 1));
  return { ...scenario, id, nativeId, requestId, runId, prompt, rows: events.map(stamp) };
}

// The test-only plugin writes deterministic pre-step aborts through the native
// persistence service. No prompt or active agent is needed to seed those files.
function seedBundle(dir: string, runs: ReturnType<typeof seedRun>[]) {
  const hostBundleDir = path.join(dir, 'host');
  fs.cpSync(path.resolve('dsh-bundles/lobsterai-host'), hostBundleDir, { recursive: true });
  fs.appendFileSync(path.join(hostBundleDir, 'cordis.patch.yml'),
    "\n- insert:\n    - id: test-inbox-seed\n      name: './plugins/test-inbox-seed.mjs'\n");
  const journals = runs.map(({ nativeId, rows }) => ({ id: nativeId, rows }));
  fs.writeFileSync(path.join(hostBundleDir, 'plugins', 'test-inbox-seed.mjs'), `
    export const inject = ['agents', 'sessionPersistence'];
    export function apply(ctx) {
      ctx.on('agent/created', async ({ agent }) => {
        if (agent.id !== 'session-seed') return;
        for (const {id, rows} of ${JSON.stringify(journals)}) {
          const handle = await ctx.sessionPersistence.create({ ...agent.session.header, id, createdAt: 1000 },
            { inheritedEventCount: 0 });
          try { await handle.append(rows); await handle.flush(); } finally { await handle.close(); }
        }
      });
    }
  `);
  return hostBundleDir;
}

function connect(store: CoworkStore, hostManager: DshHostManager) {
  const adapter = new DshRuntimeAdapter({
    hostManager, resolveModelSelection: () => selection,
    store: {
      remote: store.remote, remoteCreationOwner: () => owner, desktopStopRoute: () => route,
      runSessionTransaction: operation => store.runSessionTransaction(operation),
      getSession: (id, limit) => store.getSession(id, limit),
      addMessage: (...args) => store.addMessage(...args),
      updateMessageContent: (id, messageId, content, metadata) => store.updateMessage(id, messageId, { content, metadata }),
      updateSession: (id, updates) => store.updateSession(id, { ...updates, modelOverride: updates.modelOverride ?? undefined }),
    },
  });
  const service = new SessionCommandService(store, adapter, () => owner, {
    canRecover: () => true, recoveryTarget: () => route,
  });
  return { adapter, service };
}

async function verifyImFollowUp(
  run: ReturnType<typeof seedRun>, store: CoworkStore, adapter: DshRuntimeAdapter,
  client: ReturnType<DshHostManager['getClient']>, cwd: string, prompts: string[],
) {
  const before = prompts.length;
  const imStore = new IMStore(store.remote.db);
  const group = {
    platform: RetainedImPlatform.Popo, instanceId: run.name, chatType: ImPeerKind.Group,
    chatId: '9000001', senderId: 'alert-bot', agentId: AgentId.Main,
  };
  const peer = group.chatType + ':' + group.chatId;
  const bot = buildMappingPlatform(group.platform, group.instanceId);
  imStore.recordGroupSessionRoute(peer, bot, run.id, group.agentId);
  const sendReply = vi.fn<DshImInboundHandlerDeps['sendReply']>(async () => ({}));
  const handler = new DshImInboundHandler({
    coworkStore: store, imStore, runtime: adapter, sendReply, getDefaultCwd: () => cwd,
  });
  const alerts = ['001', '002'].map(messageId => ({
    ...group, text: 'IM-ALERT-' + messageId, messageId, replyContext: { messageId },
  }));
  const accepted: string[] = [];
  const origins: (string | undefined)[] = [];
  const pending: Promise<void>[] = [];
  const onAccepted = (id: string, requestId: string) => {
    if (id !== run.id) return;
    accepted.push(requestId);
    const current = store.remote.run(id);
    origins.push(current ? store.remote.getDispatchSummary(id, current.runId)?.origin : undefined);
    // Reproduce a second alert and its duplicate precisely at admission, before
    // the first alert is guaranteed to have been consumed by the DSH worker.
    if (accepted.length === 1) pending.push(handler.enqueue(alerts[1]), handler.enqueue(alerts[1]));
  };
  adapter.on(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, onAccepted);
  try {
    await handler.enqueue(alerts[0]);
    await Promise.all(pending);
    expect(accepted).toHaveLength(2);
    expect(new Set(accepted).size).toBe(2);
    expect(origins).toEqual([LocalDispatchOrigin.Im, LocalDispatchOrigin.Im]);
    expect(prompts).toHaveLength(before + alerts.length);
    expect(prompts[before]).not.toContain(alerts[1].text);
    for (const [index, alert] of alerts.entries()) {
      expect(prompts[before + index]).toContain(alert.text);
      expect(sendReply).toHaveBeenNthCalledWith(index + 1, expect.objectContaining({
        chatId: group.chatId, instanceId: group.instanceId, replyContext: alert.replyContext, text: 'Processed new input.',
      }));
    }
    expect(sendReply).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(store.remote.run(run.id)?.status).toBe(RemoteRunStatus.Succeeded), { timeout: 10_000 });
    const ledger = store.remote.entries<{ status: string }>('runHistory:' + run.id + ':');
    expect(ledger.map(row => row.value.status).sort()).toEqual([
      RemoteRunStatus.Cancelled, RemoteRunStatus.Succeeded, RemoteRunStatus.Succeeded,
    ]);
    expect(imStore.getSessionMapping(peer, bot, group.agentId)?.coworkSessionId).toBe(run.id);
    const session = store.getSession(run.id)!;
    expect(session.claudeSessionId).toBe(DSH_SESSION_ID_PREFIX + run.nativeId);
    expect(session.messages.filter(message => message.type === 'user').map(message => message.content))
      .toEqual([run.prompt, ...alerts.map(alert => '[' + group.senderId + '] ' + alert.text)]);
    const page = await client.getSessionEvents(run.nativeId);
    expect(page.hasMore).toBe(false);
    const events = (page.records as { event: { type: string; data: { source?: { rpcId?: string } } } }[]).map(row => row.event);
    expect(events.slice(0, run.rows.length)).toMatchObject(run.rows);
    expect(events.filter(event => event.type === DshChildEvent.User && event.data.source?.rpcId)
      .map(event => event.data.source?.rpcId)).toEqual(accepted);
    expect(await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId: run.nativeId, requestId: accepted[1] }))
      .toMatchObject({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false });
  } finally {
    adapter.off(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, onAccepted);
    handler.dispose();
  }
}

test.each(cases.filter(item => !item.deleteOnly && !item.successor && !item.queued)
  .flatMap(item => [true, false].map(includeReply => ({ ...item, includeReply }))))(
  'cold stop with final child notices settles once for $name (reply=$includeReply)', async scenario => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lob-child-')));
    let file = await SqliteStore.create(dir);
    let connection: ReturnType<typeof connect> | undefined;
    try {
      const original = new CoworkStore(file.getDatabase());
      original.remoteCreationOwner = () => owner;
      await original.remote.waitRunRecovery();
      const run = seedRun(original, dir, scenario, childSessionId);
      file.close();
      file = await SqliteStore.create(dir);
      const store = new CoworkStore(file.getDatabase());
      store.remoteCreationOwner = () => owner;
      await store.remote.waitRunRecovery();
      store.resetRunningSessions();
      const events = scenario.includeReply ? stopped : stoppedWithoutReply;
      const { rows, input } = structuredClone({ rows: events, input: childInput });
      input.source.rpcId = run.requestId;
      const journal = childJournal(rows);
      const client = {
        async callOps(action: string, params: object, signal?: AbortSignal, check?: () => void) {
          signal?.throwIfAborted();
          check?.();
          return remoteTurnOperation(journal.ctx, params,
            action === DshOpsAction.CancelDesktopTurn || action === DshOpsAction.CancelRemoteTurn,
            action === DshOpsAction.InspectDesktopTurn || action === DshOpsAction.CancelDesktopTurn);
        },
      };
      connection = connect(store, { isReady: () => true, getClient: () => client } as unknown as DshHostManager);
      expect(store.remote.getDispatchSummary(run.id, run.runId)?.isPriorBoot).toBe(true);
      connection.service.recovery.gatewayReady();
      await vi.waitFor(() => expect(store.remote.run(run.id)?.status).toBe(RemoteRunStatus.Cancelled), { timeout: 5000 });
      const reconcile = () => connection!.service.reconcileSession(run.id);
      await Promise.all([reconcile(), reconcile()]);
      await reconcile();
      expect(store.remote.run(run.id)?.status).toBe(RemoteRunStatus.Cancelled);
      expect(store.remote.get('desktopStop:' + run.id)).toBeNull();
      expect(store.remote.get('pendingRunStop:' + run.id)).toBeNull();
      expect(store.getSession(run.id, 0)?.status).toBe(CoworkSessionStatusValue.Idle);
      expect(journal.append).toHaveBeenCalledTimes(1);
    } finally {
      connection?.service.recovery.dispose();
      await connection?.adapter.waitForPendingStops();
      if (file.getDatabase().open) file.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);

test.skipIf(!fs.existsSync(path.join(runtimeDir, 'lib/bin.js')))(
  'cold DSH stops recover returned desktop, IM, cron and phone inputs without replay or deleting a successor',
  async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lob-stop-')));
    const cwd = path.join(dir, 'workspace');
    const requests: string[] = [];
    const prompts: string[] = [];
    const tickets: string[] = [];
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString();
      requests.push(raw);
      const body = JSON.parse(raw);
      const latest = body.messages?.at(-1);
      if (body.tools?.length && latest?.role !== 'tool') prompts.push(JSON.stringify(body.messages));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // A real DSH tool writes one separate file per side effect. A replay must
      // neither consume another model turn nor produce a second file.
      const createTicket = body.tools?.length && latest?.role === 'user' && JSON.stringify(latest).includes('IM-ALERT-003');
      const filePath = path.join(cwd, 'ticket-' + tickets.length + '.txt');
      if (createTicket) tickets.push(filePath);
      const choices = createTicket ? [
        { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null },
        { index: 0, delta: { tool_calls: [{ id: 'call_ticket', index: 0, type: 'function', function: {
          name: 'write', arguments: JSON.stringify({ file_path: filePath, content: 'ticket-created' }),
        } }] }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'tool_calls' },
      ] : [
        { index: 0, delta: { role: 'assistant', content: 'Processed new input.' }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ];
      for (const choice of choices) {
        res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: body.model, choices: [choice] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
    let file: SqliteStore | undefined;
    let host: DshHostManager | undefined;
    let connection: ReturnType<typeof connect> | undefined;
    try {
      fs.mkdirSync(cwd);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback port');
      file = await SqliteStore.create(dir);
      const initial = new CoworkStore(file.getDatabase());
      initial.remoteCreationOwner = () => owner;
      await initial.remote.waitRunRecovery();
      let clock = Date.now();
      const premature = vi.fn();
      const pendingScheduler = new LobsterScheduler({
        db: initial.remote.db, ownership: initial, now: () => clock,
        executor: (task, signal, id) => executeDshScheduledTask({
          hostManager: { isReady: () => true, start: vi.fn() },
          runtimeAdapter: { startSession: premature } as unknown as DshRuntimeAdapter, coworkStore: initial,
          getDefaultCwd: () => cwd, reconcileSession: async () => false,
        }, task, signal, id),
      });
      const cron = cases.find(item => item.origin === LocalDispatchOrigin.Cron)!;
      const scheduledTask = pendingScheduler.createTask({
        name: cron.name, description: '', enabled: true, agentId: AgentId.Main, sessionKey: null,
        schedule: { kind: ScheduleKind.At, at: new Date(clock + 10_000).toISOString() },
        sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
        payload: { kind: PayloadKind.AgentTurn, message: 'NEW-FOLLOW-UP-' + cron.name, timeoutSeconds: 60 },
        delivery: { mode: DeliveryMode.None },
      }, cron.name);
      const runs = cases.map(scenario => seedRun(initial, cwd, scenario));
      initial.resetRunningSessions();
      clock += 10_000;
      expect(await pendingScheduler.tick()).toEqual([scheduledTask.id]);
      expect(premature).not.toHaveBeenCalled();
      const waiting = pendingScheduler.getTask(scheduledTask.id)?.state.waitingRun;
      expect(waiting?.id).toBeTruthy();
      file.close();
      host = new DshHostManager({ userDataDir: dir, skillsDir: path.join(dir, 'skills'), runtimeDir,
        hostBundleDir: seedBundle(dir, runs), executablePath: process.execPath, skipElectronRunAsNode: true });
      await host.start();
      await host.getClient().createSession({ sessionId: 'session-seed', cwd });
      await host.stop();
      await host.start();
      await host.syncProviders({ providers: [{ id: selection.provider, displayName: 'Mock', api: 'openai-completions',
        baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test', models: [{ id: selection.model, name: 'Mock' }] }] });
      const client = host.getClient();
      file = await SqliteStore.create(dir);
      const store = new CoworkStore(file.getDatabase());
      store.remoteCreationOwner = () => owner;
      const { remote } = store;
      await remote.waitRunRecovery();
      const eligible = runs.filter(run => !run.successor && !run.deleteOnly);
      const deleteOnly = runs.find(run => run.deleteOnly)!;
      const protectedRun = runs.find(run => run.successor)!;
      const inspect = ({ nativeId, requestId }: typeof runs[number]) =>
        client.callOps(DshOpsAction.InspectDesktopTurn, { sessionId: nativeId, requestId });
      const history = async ({ nativeId }: typeof runs[number]) => {
        const page = await client.getSessionEvents(nativeId);
        expect(page.hasMore).toBe(false);
        return (page.records as { event: unknown }[]).map(record => record.event);
      };
      for (const run of eligible) {
        expect(remote.getDispatchSummary(run.id, run.runId)).toMatchObject({
          origin: run.origin, phase: LocalDispatchPhase.Dispatching, isPriorBoot: true,
        });
        expect(await inspect(run)).toMatchObject({ status: run.queued ? DshRemoteTurnStatus.Unknown : DshRemoteTurnStatus.Cancelled, hasActiveRun: true,
          pendingItem: 'claim-' + run.name, activity: { nextTurn: 1, nextStep: 0 } });
      }
      connection = connect(store, host);
      const { adapter, service } = connection;
      await adapter.probeRemoteDecisions();
      service.recovery.gatewayReady();
      await vi.waitFor(() => {
        expect(eligible.map(run => [run.name, remote.run(run.id)?.status]))
          .toEqual(eligible.map(run => [run.name, RemoteRunStatus.Cancelled]));
      }, { timeout: 20_000 });
      expect(requests).toHaveLength(0);
      const deletion = new SessionDeletionService(store, adapter, () => {}, () => owner, undefined,
        id => service.reconcileSession(id), id => service.recovery.requestStop(id));
      // An unrelated reconciliation without a stop intent cannot withdraw an input.
      expect(await inspect(deleteOnly)).toMatchObject({ hasActiveRun: true, activity: { nextTurn: 1 } });
      await deletion.deleteLocal(deleteOnly.id);
      expect(store.getSession(deleteOnly.id)).toBeNull();
      expect(await inspect(deleteOnly)).toMatchObject({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
      await expect(deletion.deleteLocal(protectedRun.id)).rejects.toThrow(t('sessionDeletionStopUnconfirmed'));
      expect(remote.run(protectedRun.id)?.status).toBe(RemoteRunStatus.Reconciling);
      expect(remote.get('desktopStop:' + protectedRun.id)).toMatchObject({ runId: protectedRun.runId });
      expect(await inspect(protectedRun)).toMatchObject({ hasActiveRun: true, activity: { nextTurn: 2 } });
      expect(await history(protectedRun)).toMatchObject(protectedRun.rows);
      expect(requests).toHaveLength(0);

      for (const run of eligible) {
        const previousCount = prompts.length;
        const { id, nativeId, name } = run;
        expect(remote.get('desktopStop:' + id)).toBeNull();
        expect(remote.get('pendingRunStop:' + id)).toBeNull();
        expect(store.getSession(id, 0)?.status).toBe(CoworkSessionStatusValue.Idle);
        expect(store.getSession(id)?.messages.map(message => message.content)).toEqual([run.prompt]);
        expect(await inspect(run)).toMatchObject({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
        const discard = queue([], 1);
        expect(await history(run)).toMatchObject([...run.rows, {
          seq: run.rows.length, type: discard.type, data: { ...discard.data, outcome: 'canceled' },
        }]);
        if (run.origin === LocalDispatchOrigin.Im) {
          await verifyImFollowUp(run, store, adapter, client, cwd, prompts);
          continue;
        }
        const prompt = 'NEW-FOLLOW-UP-' + name;
        if (run.origin === LocalDispatchOrigin.Cron) {
          const requestId = waiting!.id;
          const scheduler = new LobsterScheduler({
            db: remote.db, ownership: store, now: () => clock,
            executor: (task, signal, runId) => executeDshScheduledTask({
              hostManager: host!, runtimeAdapter: adapter, coworkStore: store, getDefaultCwd: () => cwd,
              reconcileSession: sessionId => service.reconcileSession(sessionId),
            }, task, signal, runId),
          });
          clock += 60_000;
          scheduler.reconcileMissedJobs();
          expect(await scheduler.tick()).toEqual([name]);
          expect(await scheduler.tick()).toEqual([]);
          expect(scheduler.countRuns(name)).toBe(1);
          const [scheduled] = scheduler.listRuns(name);
          expect(scheduled.id).toBe(requestId);
          expect(scheduled).toMatchObject({ sessionId: id, summary: 'Processed new input.', deliveryStatus: RunDeliveryStatus.NotRequested });
          expect(prompts).toHaveLength(previousCount + 1);
          expect(prompts.at(-1)).toContain(prompt);
          const next = remote.run(id)!;
          expect(next.status).toBe(RemoteRunStatus.Succeeded);
          expect(next.runId).not.toBe(run.runId);
          expect(remote.getDispatchSummary(id, next.runId)?.origin).toBe(LocalDispatchOrigin.Cron);
          const binding = remote.get<{ sessionKey: string; runId: string }>('gatewayRun:' + id)!;
          expect(binding.runId).toBe(requestId);
          expect(await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId: binding.sessionKey, requestId }))
            .toMatchObject({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false });
          await deletion.deleteLocal(id);
          expect(store.getSession(id)).toBeNull();
          continue;
        }
        const mobile = run.origin === LocalDispatchOrigin.Mobile;
        const nextRun = 'next-' + name;
        const requestId = mobile ? mobileRequestId(nextRun) : 'new-' + name;
        const submit = (options: { sessionId: string; prompt: string }) => service.submit(options, false, async () => {
          expect(options).toMatchObject({ sessionId: id, prompt });
          const next = reserveCoworkInput(store, id, prompt).prepare(() => owner, mobile ? undefined : requestId, adapter.supportsLocalTurnEvidence());
          expect(next.options.requestId).toBe(requestId);
          await adapter.continueSession(id, prompt, next.options);
          return { success: true };
        });
        if (mobile) {
          service.configure(vi.fn(), submit);
          const entry = reserveMobileCommand(store, id, nextRun, prompt);
          expect(await service.execute(entry, () => true)).toEqual({ outcome: 'started' });
        } else {
          expect(await submit({ sessionId: id, prompt })).toEqual({ success: true });
        }
        expect(await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId: nativeId, requestId }))
          .toMatchObject({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false });
        expect(prompts.at(-1)).toContain(prompt);
        expect(prompts).toHaveLength(previousCount + 1);
        await deletion.deleteLocal(id);
        expect(store.getSession(id)).toBeNull();
      }
      expect(requests.join('')).not.toContain(staleMarker);
      expect(prompts).toHaveLength(eligible.length + 1); // Two separate IM messages.
      expect(store.getSession(protectedRun.id)?.messages.map(message => message.content)).toEqual([protectedRun.prompt]);
      expect(await history(protectedRun)).toMatchObject(protectedRun.rows);

      const im = runs.find(run => run.origin === LocalDispatchOrigin.Im && !run.successor)!;
      const alert = (messageId: string) => ({
        platform: RetainedImPlatform.Popo, instanceId: im.name, chatType: ImPeerKind.Group,
        chatId: '9000001', senderId: 'alert-bot', agentId: AgentId.Main,
        text: 'IM-ALERT-' + messageId, messageId, replyContext: { messageId },
      });
      for (const phase of [1, 2]) {
        connection.service.recovery.dispose();
        connection.adapter.stopAllSessions();
        await connection.adapter.waitForPendingStops();
        await host.stop();
        file.close();
        await host.start();
        await host.syncProviders({ providers: [{ id: selection.provider, displayName: 'Mock', api: 'openai-completions',
          baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test', models: [{ id: selection.model, name: 'Mock' }] }] });
        file = await SqliteStore.create(dir);
        const reopened = new CoworkStore(file.getDatabase());
        reopened.remoteCreationOwner = () => owner;
        await reopened.remote.waitRunRecovery();
        reopened.resetRunningSessions();
        connection = connect(reopened, host);
        const { adapter: runtime, service: commands } = connection;
        await runtime.probeRemoteDecisions();
        commands.recovery.gatewayReady();
        const sendReply = vi.fn<DshImInboundHandlerDeps['sendReply']>(async () => ({}));
        const handler = new DshImInboundHandler({ coworkStore: reopened, imStore: new IMStore(reopened.remote.db),
          runtime, sendReply, getDefaultCwd: () => cwd });
        const before = prompts.length;
        try {
          if (phase === 1) {
            await Promise.all([handler.enqueue(alert('002')), handler.enqueue(alert('002'))]);
            expect(prompts).toHaveLength(before);
            expect(sendReply).not.toHaveBeenCalled();
            let queued: Promise<void> | undefined;
            runtime.once(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, () => {
              queued = handler.enqueue(alert('004'));
              handler.dispose();
            });
            await handler.enqueue(alert('003'));
            expect(queued).toBeDefined();
            await queued;
          } else {
            expect(handler.resumePending()).toBe(1);
            await handler.enqueue(alert('003'));
            expect(handler.resumePending()).toBe(0);
            await handler.enqueue(alert('004'));
            await vi.waitFor(() => expect(sendReply).toHaveBeenCalledTimes(1), { timeout: 20_000 });
            expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ replyContext: alert('004').replyContext }));
          }
          await vi.waitFor(() => expect(reopened.remote.run(im.id)?.status).toBe(RemoteRunStatus.Succeeded), { timeout: 15_000 });
          expect(prompts).toHaveLength(before + 1);
          expect(prompts.at(-1)).toContain(phase === 1 ? alert('003').text : alert('004').text);
          const messages = reopened.getSession(im.id)!.messages.filter(item => item.type === 'user');
          for (const id of ['001', '002', '003', '004']) {
            expect(messages.filter(item => item.content.includes(alert(id).text))).toHaveLength(phase === 1 && id === '004' ? 0 : 1);
          }
          if (phase === 2) {
            const remove = new SessionDeletionService(reopened, runtime, () => {}, () => owner, undefined,
              id => commands.reconcileSession(id), id => commands.recovery.requestStop(id));
            await remove.deleteLocal(im.id);
            expect(reopened.getSession(im.id)).toBeNull();
          }
        } finally {
          handler.dispose();
        }
      }
      expect(requests.join('')).not.toContain(staleMarker);
      expect(tickets).toHaveLength(1);
      expect(fs.readFileSync(tickets[0], 'utf8').trim()).toBe('ticket-created');
    } finally {
      try {
        connection?.service.recovery.dispose();
        if (file?.getDatabase().open) connection?.adapter.stopAllSessions();
        await connection?.adapter.waitForPendingStops();
      } finally {
        try {
          await host?.stop();
        } finally {
          if (file?.getDatabase().open) file.close();
          await new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
          });
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
        }
      }
    }
  }, 240_000,
);
