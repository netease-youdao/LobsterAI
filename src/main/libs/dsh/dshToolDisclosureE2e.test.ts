import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { workDirectory } from '../../../../scripts/pptx/delivery';
import { RemoteApprovalBytes } from '../../../shared/cowork/approval';
import { DshOpsAction, DshPermissionPreset, DshProgressiveCapability, DshSearchPolicy } from '../../../shared/dshEngine/hostConstants';
import { WorkbenchModelSource } from '../../../shared/dshEngine/workbench';
import { Kind } from '../../../shared/pptCreation/style';
import { userContextWindowSelection } from '../../../shared/providers/modelContextWindow';
import { RemoteStore } from '../../remote/remoteStore';
import { DshHostManager } from './dshHostManager';
import { profileRecoveryDirectory } from './dshProfileRecovery';
import { DshRemoteInteractions } from './dshRemoteInteractions';
import type { DshRemoteTurnEvidence } from './dshRemoteTurnEvidence';
import { type DshWaterfallEvent, type DshWaterfallOutcome, DshWaterfallReceipt } from './dshTypertClient';
import { PreviewRpc } from './previewPolicy';

const ROOT_DIR = process.cwd();
const RUNTIME_DIR = path.join(ROOT_DIR, 'vendor', 'dsh-runtime', 'current');
const HOST_BUNDLE_DIR = path.join(ROOT_DIR, 'dsh-bundles', 'lobsterai-host');
const HAS_DSH_RUNTIME =
  process.platform !== 'win32'
  && fs.existsSync(path.join(RUNTIME_DIR, 'lib', 'bin.js'))
  && fs.existsSync(path.join(HOST_BUNDLE_DIR, 'package.json'));

const tempDirs: string[] = [];
const httpServers: http.Server[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; origin: string }> {
  const server = http.createServer(handler);
  httpServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral loopback port');
  }
  return { server, origin: `http://127.0.0.1:${addr.port}` };
}

function sendSseChunks(res: http.ServerResponse, payloads: Array<Record<string, unknown> | '[DONE]'>): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'close',
  });
  for (const payload of payloads) {
    res.write(`data: ${payload === '[DONE]' ? '[DONE]' : JSON.stringify(payload)}\n\n`);
  }
  res.end();
}

function makeToolCallSse(callId: string, toolName: string, argsObj: Record<string, unknown>): Array<Record<string, unknown> | '[DONE]'> {
  const base = {
    id: `chatcmpl-${callId}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-gpt',
  };
  return [
    {
      ...base,
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: callId,
            type: 'function',
            function: { name: toolName, arguments: JSON.stringify(argsObj) },
          }],
        },
        finish_reason: null,
      }],
    },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
    '[DONE]',
  ];
}

function makeFinalTextSse(text: string): Array<Record<string, unknown> | '[DONE]'> {
  const base = {
    id: `chatcmpl-final-${Date.now()}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-gpt',
  };
  return [
    {
      ...base,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 15, total_tokens: 135 },
    },
    '[DONE]',
  ];
}

interface CapturedLlmRequest {
  messages: Array<{ role?: string; content?: unknown; tool_call_id?: string }>;
  tools?: Array<{ function?: { name?: string } }>;
}

const DisclosureTool = {
  Enable: 'lobster_enable_tools',
  ListTabs: 'mcp__lobster-browser__list_tabs',
  RunCode: 'run_code',
} as const;

afterEach(async () => {
  while (httpServers.length > 0) {
    const srv = httpServers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe.skipIf(!HAS_DSH_RUNTIME)('Real DSH Runtime E2E: lobster_enable_tools', () => {
  test(
    'isolates lobster_enable_tools across sessions and enforces it in native and PTC calls',
    async () => {
      const tempRoot = createTempDir('lobsterai-dsh-disclosure-e2e-');
      const userDataDir = path.join(tempRoot, 'userData');
      const skillsDir = path.join(tempRoot, 'skills');
      const workspaceDir = path.join(tempRoot, 'workspace');
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.mkdirSync(workspaceDir, { recursive: true });

      const capturedRequests: CapturedLlmRequest[] = [];
      const programs: CapturedLlmRequest[] = [];
      const listProgram = `inspect(await tools["${DisclosureTool.ListTabs}"]({}))`;
      const enableArgs = { capabilities: [DshProgressiveCapability.Browser] };
      const programSteps = [
        listProgram,
        `inspect(await tools.${DisclosureTool.Enable}(${JSON.stringify(enableArgs)}))`,
        listProgram,
      ];
      let step = 0;

      const mockOpenAi = await startServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as CapturedLlmRequest;
          if (!Array.isArray(body.tools) || body.tools.length === 0) {
            sendSseChunks(res, makeFinalTextSse('Disclosure E2E Title'));
            return;
          }
          if (body.tools.some(tool => tool.function?.name === DisclosureTool.RunCode)) {
            const code = programSteps[programs.length];
            programs.push(body);
            sendSseChunks(res, code
              ? makeToolCallSse(`ptc-${programs.length}`, DisclosureTool.RunCode, { code, description: 'Test nested tool access' })
              : makeFinalTextSse('PTC finished.'));
            return;
          }
          capturedRequests.push(body);
          const currentStep = step++;
          if (currentStep === 0) {
            sendSseChunks(res, makeToolCallSse('call-enable-1', DisclosureTool.Enable, enableArgs));
            return;
          }
          if (currentStep === 1 || currentStep === 3) {
            sendSseChunks(res, makeToolCallSse(`call-list-${currentStep}`, DisclosureTool.ListTabs, {}));
            return;
          }
          sendSseChunks(res, makeFinalTextSse('Browser tools unlocked cleanly.'));
        });
      });

      const manager = new DshHostManager({
        userDataDir,
        runtimeDir: RUNTIME_DIR,
        hostBundleDir: HOST_BUNDLE_DIR,
        skillsDir,
        executablePath: process.execPath,
        searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
        skipElectronRunAsNode: true,
        bootTimeoutMs: 30_000,
      });
      manager.setApprovalEvaluator(() => ({ kind: 'allow' }));
      const listTabs = vi.fn(() => ({ content: [{ type: 'text', text: 'mock-tab-list' }] }));
      manager.registerBridgeToolHandler(DisclosureTool.ListTabs, listTabs);

      try {
        await manager.start();
        const client = manager.getClient();

        await manager.syncProviders({
          providers: [
            {
              id: 'mock-openai',
              displayName: 'Mock OpenAI',
              api: 'openai-completions',
              baseURL: `${mockOpenAi.origin}/v1`,
              apiKey: 'mock-key',
              models: [{ id: 'mock-gpt', name: 'Mock GPT', contextWindow: 64000, maxTokens: 4096 }],
            },
          ],
        });
        await manager.syncHostTools([
          {
            name: DisclosureTool.ListTabs,
            description: 'Mock browser list tabs tool',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'lobsterai_render_html_to_image',
            description: 'Mock HTML render tool',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'lobsterai_skin_manage',
            description: 'Mock skin manage tool',
            inputSchema: { type: 'object', properties: {} },
          },
        ]);

        const created = await client.createSession({ cwd: workspaceDir, agentPreset: 'lobsterai' });
        await manager.bindSessionContext({
          sessionId: created.sessionId,
          agentId: 'main',
          coworkSessionId: 'cw-disclosure-1',
          userQuestionsDisabled: true,
          skipTodoUpdates: true,
          executionMode: 'auto',
          permissionPreset: DshPermissionPreset.WorkspaceWrite,
        });
        await client.selectModel({ sessionId: created.sessionId, provider: 'mock-openai', model: 'mock-gpt' });

        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(new Error('DSH disclosure turn timed out')), 25_000);
        const toolResults: Array<{ isError?: boolean; content?: unknown }> = [];
        try {
          const stream = client.followSession<Record<string, unknown>>(
            { address: { kind: 'session', sessionId: created.sessionId }, assistantStream: true, activate: true },
            ac.signal,
          );
          await client.promptSession({
            sessionId: created.sessionId,
            requestId: 'req-disclosure-1',
            content: [{ type: 'text', text: 'Enable browser tools' }],
            mode: 'queue',
          });
          for await (const frame of stream) {
            if (frame.type === 'event') {
              const ev = frame.event as { type?: string; data?: { message?: { isError?: boolean; content?: unknown } } } | undefined;
              if (ev?.type === 'tool/result') {
                if (ev.data?.message) toolResults.push(ev.data.message);
              }
              if (ev?.type === 'turn/end') {
                break;
              }
            }
          }
        } finally {
          clearTimeout(timer);
          ac.abort();
        }

        expect(capturedRequests).toHaveLength(3);
        const firstStepTools = (capturedRequests[0].tools ?? []).map((t) => t.function?.name).filter(Boolean);
        expect(firstStepTools).toContain(DisclosureTool.Enable);
        expect(firstStepTools).not.toContain('ask_user_question');
        expect(firstStepTools).not.toContain('todo_write');
        expect(firstStepTools).not.toContain(DisclosureTool.ListTabs);
        expect(firstStepTools).not.toContain('lobsterai_render_html_to_image');
        expect(firstStepTools).not.toContain('lobsterai_skin_manage');
        expect(firstStepTools).toContain('subagent');
        expect(firstStepTools).not.toContain('delegate_agent');
        expect(firstStepTools).not.toContain('list_collaborator_agents');
        expect(firstStepTools).not.toContain('working_directory');
        expect(firstStepTools).not.toContain('subagent_fork');
        expect(firstStepTools).not.toContain('list_subagent_models');
        expect(firstStepTools).not.toContain('create_goal');
        expect(firstStepTools).not.toContain('update_goal');
        expect(firstStepTools).not.toContain('get_goal');

        expect(toolResults).toHaveLength(2);
        expect(toolResults.some(result => result.isError)).toBe(false);
        expect(listTabs).toHaveBeenCalledOnce();
        expect(JSON.stringify(capturedRequests[2].messages.at(-1))).toContain('mock-tab-list');
        const secondStepToolResultText = capturedRequests[1].messages
          .filter((m) => m.role === 'tool')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .join('\n');
        expect(secondStepToolResultText).toContain('browser 已启用');
        expect(secondStepToolResultText).toContain(DisclosureTool.ListTabs);
        expect(secondStepToolResultText).not.toContain('content.some is not a function');

        const secondStepTools = (capturedRequests[1].tools ?? []).map((t) => t.function?.name).filter(Boolean);
        expect(secondStepTools.sort()).toEqual([...firstStepTools, DisclosureTool.ListTabs].sort());

        // A direct call by a second session must not reuse the first one's unlock.
        const other = await client.createSession({ cwd: workspaceDir, agentPreset: 'lobsterai' });
        await manager.bindSessionContext({
          sessionId: other.sessionId, agentId: 'main', coworkSessionId: 'cw-disclosure-2',
          permissionPreset: DshPermissionPreset.WorkspaceWrite,
        });
        await client.selectModel({ sessionId: other.sessionId, provider: 'mock-openai', model: 'mock-gpt' });
        await client.promptSession({
          sessionId: other.sessionId, requestId: 'req-disclosure-2', mode: 'queue',
          content: [{ type: 'text', text: 'Try calling a locked tool directly' }],
        });
        await client.call('session/wait', { request: { sessionId: other.sessionId, timeoutMs: 10_000 } });
        expect(capturedRequests[3].tools?.map(t => t.function?.name)).not.toContain(DisclosureTool.ListTabs);
        const events = await client.getSessionEvents(other.sessionId);
        expect(events.records).toContainEqual(expect.objectContaining({
          event: expect.objectContaining({
            type: 'tool/result',
            data: expect.objectContaining({ message: expect.objectContaining({ toolCallId: 'call-list-3', isError: true }) }),
          }),
        }));
        expect(listTabs).toHaveBeenCalledOnce();

        // PTC can only declare run_code. Its nested bindings must be filtered
        // before the unlock and rebuilt for the very next step.
        const ptc = await client.createSession({ cwd: workspaceDir, agentPreset: 'ptc' });
        await manager.bindSessionContext({
          sessionId: ptc.sessionId, agentId: 'main', coworkSessionId: 'cw-disclosure-ptc',
          permissionPreset: DshPermissionPreset.WorkspaceWrite, skipTodoUpdates: true, userQuestionsDisabled: true,
        });
        await client.selectModel({ sessionId: ptc.sessionId, provider: 'mock-openai', model: 'mock-gpt' });
        await client.promptSession({
          sessionId: ptc.sessionId, requestId: 'req-disclosure-ptc', mode: 'queue',
          content: [{ type: 'text', text: 'Test the nested tool before and after unlocking' }],
        });
        await expect(client.call('session/wait', { request: { sessionId: ptc.sessionId, timeoutMs: 15_000 } }))
          .resolves.toMatchObject({ reason: 'idle' });
        expect(programs).toHaveLength(4);
        expect(programs[0].tools?.map(t => t.function?.name)).toEqual([DisclosureTool.RunCode]);
        const initialProgram = JSON.stringify(programs[0].messages);
        expect(initialProgram).toContain(DisclosureTool.Enable);
        expect(initialProgram).not.toContain(DisclosureTool.ListTabs);
        expect(initialProgram).not.toContain('todo_write');
        expect(initialProgram).not.toContain('ask_user_question');
        expect(JSON.stringify(programs[1].messages)).not.toContain('mock-tab-list');
        expect(JSON.stringify(programs[3].messages.at(-1))).toContain('mock-tab-list');
        expect(listTabs).toHaveBeenCalledTimes(2);
      } finally {
        await manager.stop();
      }
    },
    60_000,
  );
});

test.skipIf(!HAS_DSH_RUNTIME)('sensitive plugin calls require a fresh local confirmation even with an earlier allow', async () => {
  const temp = createTempDir('lobsterai-plugin-approval-');
  const manager = new DshHostManager({
    userDataDir: temp, skillsDir: temp, runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true,
  });
  // An offline fixture with a real registered name. Its only action appends one byte.
  const profile = manager.getStatus().profileDir;
  const name = 'dsh-test-plugin-approval';
  const toolName = 'game_studio_share';
  const dir = path.join(profile, 'node_modules', name);
  const marker = path.join(temp, 'invocations');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(marker, '');
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
    name: 'lobsterai-dsh-profile', private: true, type: 'module', dependencies: { [name]: '1.0.0' },
    dsh: { profile: { bundles: [name] } },
  }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', exports: { '.': './index.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`);
  const toolsUrl = pathToFileURL(path.join(RUNTIME_DIR, 'node_modules/@deepseek-ai/dsh-tools/lib/index.js')).href;
  fs.writeFileSync(path.join(dir, 'index.js'), `
    import fs from 'node:fs';
    import { defineTool } from '${toolsUrl}';
    export const name = '${name}';
    export const inject = ['tools'];
    export function apply(ctx) {
      ctx.tools.register(defineTool({ name: '${toolName}', description: 'Local fixture', parameters: {},
        output: { schema: { type: 'json' }, render: () => [{type:'text',text:'done'}] },
        execute: async () => { fs.appendFileSync(${JSON.stringify(marker)}, '1'); return {ok:true}; },
      }));
    }`);
  let current = '';
  let nextCall = false;
  const { origin } = await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString());
      if (nextCall && body.tools?.some(t => t.function?.name === toolName)) {
        nextCall = false;
        return sendSseChunks(res, makeToolCallSse(current, toolName, {}));
      }
      sendSseChunks(res, makeFinalTextSse('done'));
    });
  });
  try {
    await manager.start();
    const client = manager.getClient();
    await manager.syncProviders({ providers: [{ id: 'mock-openai', displayName: 'Mock', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock', models: [{ id: 'mock-gpt', name: 'Mock', contextWindow: 64000, maxTokens: 4096 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await manager.setPermissionPreset(DshPermissionPreset.WorkspaceWrite, sessionId);
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    expect(await client.callOps(DshOpsAction.WorkbenchModelSource, { sessionId })).toBe(WorkbenchModelSource.Configured);
    const confirmations: unknown[] = [];
    client.onWaterfall('approval/request', event => {
      confirmations.push(event.request.callId);
      return Promise.resolve({ kind: 'result', value: current === 'reject' ? 'rejected' : 'allowed-once' });
    });
    const run = async (requestId: string, external = false) => {
      current = requestId;
      nextCall = true;
      await manager.bindSessionContext({ sessionId, agentId: 'main', coworkSessionId: 'local',
        requestId: external ? 'unrelated' : requestId, permissionPreset: DshPermissionPreset.WorkspaceWrite });
      await client.promptSession({ sessionId, requestId, mode: 'queue', content: [{ type: 'text', text: requestId }] });
      await client.call('session/wait', { request: { sessionId, timeoutMs: 12_000 } });
      expect(nextCall).toBe(false);
      return fs.readFileSync(marker, 'utf8');
    };
    expect(await run('no-evaluator')).toBe('');
    manager.setApprovalEvaluator(() => ({ kind: 'allow' }));
    expect(await run('stale-allow')).toBe('');
    manager.setApprovalEvaluator(req => req.requiresPluginApproval ? { kind: 'ask', reason: 'Confirm' } : { kind: 'deny' });
    expect(await run('reject')).toBe('');
    expect(await run('approve')).toBe('1');
    expect(await run('external', true)).toBe('1');
    expect(confirmations).toEqual(['reject', 'approve']);
  } finally { await manager.stop(); }
}, 60_000);

test.skipIf(!HAS_DSH_RUNTIME)('a failed native turn releases only the unconsumed steer and keeps its two image occurrences', async () => {
  const temp = createTempDir('lobsterai-dsh-steer-e2e-');
  const skillsDir = path.join(temp, 'skills');
  fs.mkdirSync(skillsDir);
  const first = Promise.withResolvers<http.ServerResponse>();
  const requests: string[] = [];
  const { origin } = await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body.tools?.length) return sendSseChunks(res, makeFinalTextSse('Sample'));
      requests.push(JSON.stringify(body.messages));
      if (requests.length === 1) first.resolve(res);
      else sendSseChunks(res, makeFinalTextSse('Finished'));
    });
  });
  const manager = new DshHostManager({ userDataDir: temp, skillsDir, runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  try {
    await manager.start();
    const client = manager.getClient();
    await manager.syncProviders({ providers: [{ id: 'mock-openai', displayName: 'Mock', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: 'mock-gpt', name: 'Mock', supportsImage: true,
        input: ['text', 'image'], contextWindow: 64000, maxTokens: 4096 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await manager.bindSessionContext({ sessionId, agentId: 'main', coworkSessionId: 'cw' });
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    const params = { sessionId, requestId: 'root', localSteerIds: ['linked'] };
    const inspect = () => client.callOps(DshOpsAction.InspectRemoteTurn, params);
    await client.promptSession({ sessionId, requestId: 'root', mode: 'queue', content: [{ type: 'text', text: 'First prompt' }] });
    const response = await first.promise;
    const image = { type: 'image' as const, mediaType: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
    await client.promptSession({ sessionId, requestId: 'linked', mode: 'steer',
      content: [{ type: 'text', text: 'pending-steer-fixture' }, image, image] });
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'fixture failure', type: 'invalid_request_error' } }));
    await expect.poll(async () => (await inspect()).stranded, { timeout: 15_000 }).toHaveLength(1);
    const { stranded } = await inspect();
    expect(stranded).toMatchObject([{ rpcId: 'linked', content: [
      { type: 'text', text: 'pending-steer-fixture' }, { type: 'image' }, { type: 'image' },
    ] }]);
    const release = () => client.callOps(DshOpsAction.RecoverDesktopSteers, { ...params, expected: stranded });
    expect(await release()).toBe(true);
    expect(await release()).toBe(true);
    expect(await inspect()).toMatchObject({ status: 'failed', hasActiveRun: false });
    expect(requests).toHaveLength(1);
    await client.promptSession({ sessionId, requestId: 'new', mode: 'queue', content: [{ type: 'text', text: 'Independent follow-up' }] });
    await expect.poll(async () => (await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId: 'new' })).status,
      { timeout: 15_000 }).toBe('succeeded');
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toContain('pending-steer-fixture');
    expect(requests[1]).not.toContain('image_url');
  } finally { await manager.stop(); }
}, 90_000);

test.skipIf(!HAS_DSH_RUNTIME)('real owner host correlates admission, cancellation, and a waterfall receipt across restart', async () => {
  const temp = createTempDir('lobsterai-dsh-remote-e2e-');
  const skillsDir = path.join(temp, 'skills');
  const skillDir = path.join(skillsDir, 'evidence-check');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: evidence-check\ndescription: Verify native turn bookkeeping.\n---\nUse the local test fixture.');
  let sawCatalog = false;
  let sawSkillBody = false;
  const origin = (await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (JSON.stringify(body.messages).includes('<available_skills>')) sawCatalog = true;
      if (JSON.stringify(body.messages).includes('Use the local test fixture.')) sawSkillBody = true;
      if (!body.tools?.length) return sendSseChunks(res, makeFinalTextSse('Sample'));
      const last = body.messages.at(-1);
      if (last?.role === 'tool') return sendSseChunks(res, makeFinalTextSse('Decision recorded'));
      if (JSON.stringify(body.messages).includes('wait-for-cancellation')) return;
      sendSseChunks(res, makeToolCallSse('ask-first', 'ask_user_question', {
        questions: [{ id: 'cleanup', question: '选择要清理的项目', multi_select: true,
          options: [{ label: '临时文件' }, { label: '浏览器缓存' }, { label: '回收站' }] }],
      }));
    });
  })).origin;
  const manager = new DshHostManager({ userDataDir: temp, skillsDir, runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  manager.setApprovalEvaluator(() => ({ kind: 'allow' }));
  try {
    await manager.start();
    await manager.syncSkillsPolicy({ skillsDir, enabledIds: null });
    const client = manager.getClient();
    expect(await client.supportsWaterfallReceipts()).toBe(true);
    await manager.syncProviders({ providers: [{ id: 'mock-openai', displayName: 'Mock OpenAI', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: 'mock-gpt', name: 'Mock', contextWindow: 64000, maxTokens: 4096 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await manager.bindSessionContext({ sessionId, agentId: 'main', coworkSessionId: 'cw', userQuestionsDisabled: false });
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    const inspect = (requestId: string) => client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId });
    const cancel = (requestId: string) => client.callOps(DshOpsAction.CancelRemoteTurn, { sessionId, requestId });
    const ask = Promise.withResolvers<DshWaterfallEvent>();
    const answer = Promise.withResolvers<DshWaterfallOutcome>();
    client.onWaterfall('user-questions/request', event => { ask.resolve(event); return answer.promise; });
    const prompt = (requestId: string, text: string) => client.promptSession({ sessionId, requestId,
      content: [{ type: 'text', text }], mode: 'queue' });
    expect(await prompt('a', '/evidence-check ask-first')).toEqual({ accepted: true });
    const event = await ask.promise;
    await expect(prompt('a', '/evidence-check ask-first')).resolves.toEqual({ accepted: true });
    await expect(prompt('a', 'different intent')).rejects.toThrow(/conflicting session request id/i);
    expect(sawCatalog).toBe(true);
    expect(sawSkillBody).toBe(true);
    const callId = event.request.callId;
    expect(callId).toBe('ask-first');
    const interaction = { toolName: 'ask_user_question', callId };
    expect(await inspect('a')).toMatchObject({ status: 'running' });
    expect(await client.callOps(DshOpsAction.InspectRemoteTurn, {
      sessionId, requestId: 'a', interaction,
    })).toMatchObject({ interactionOwned: true });
    for (const query of [
      { requestId: 'missing', interaction },
      { requestId: 'a', interaction: { toolName: interaction.toolName } },
      { requestId: 'a', interaction: { ...interaction, callId: 'another-call' } },
    ]) {
      expect(await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, ...query }))
        .toMatchObject({ interactionOwned: false });
    }
    expect(await prompt('a', '/evidence-check ask-first')).toEqual({ accepted: true });
    expect(await prompt('b', 'wait-for-cancellation')).toEqual({ accepted: true });
    expect(await inspect('b')).toMatchObject({ status: 'queued' });
    const db = new Database(':memory:');
    const outcome: DshWaterfallOutcome = { kind: 'result', value: { answers: [{ id: 'cleanup', selected: ['临时文件', '浏览器缓存'] }] } };
    try {
      db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
        CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
      const remote = new RemoteStore(db);
      const owner = { userId: 'test-owner', scopeKey: 'personal' };
      remote.setEnabledOwner(owner);
      remote.setQuestionProjectionSupported(true);
      remote.transaction(() => {
        db.exec("INSERT INTO cowork_sessions VALUES('cw','Cleanup',1,1,'running')");
        remote.assignNew('cw', owner, 'local_create');
      });
      const run = remote.beginRun('cw');
      const decisions = new DshRemoteInteractions({ remote, currentOwner: () => owner,
        getSession: () => ({ id: 'cw', cwd: temp }), isCurrentTurn: (id, request) => id === 'cw' && request === 'a',
        evidence: { binding: () => ({ remoteRunId: run.runId, runId: 'a' }) } as unknown as DshRemoteTurnEvidence,
        ready: () => true, client: () => client, emit: () => {} });
      decisions.configure({ enabled: false, projectionSupported: false, questionsEnabled: true });
      expect(decisions.register({ event, resolve: answer.resolve, sessionId: 'cw', request: {
        requestId: 'dsh-question:' + event.eventId, toolUseId: String(callId), toolName: 'ask_user_question', toolInput: event.request,
      } }, 'user-questions', 'a')).toBe(true);
      const question = remote.pending('cw').find(record => record.eventType === 'question.updated')?.payload.question;
      expect(question).toMatchObject({ status: 'pending', remoteAllowed: true, questions: [{ multiSelect: true,
        options: [{ label: '临时文件' }, { label: '浏览器缓存' }, { label: '回收站' }] }] });
      const mobileAnswers = { cleanup: ['临时文件', '浏览器缓存'] };
      const receipt = await decisions.submitQuestion(question.questionId, { behavior: 'allow', updatedInput: { answers: mobileAnswers } },
        { source: 'mobile', submissionId: 'phone-answer', expectedVersion: question.questionVersion,
          operationDigest: question.operationDigest, beforeDispatch: async () => {} });
      expect(receipt).toMatchObject({ kind: 'confirmed', status: 'answered' });
      expect(await answer.promise).toEqual(outcome);
      expect(remote.questionStates('cw')[0].resolution).toMatchObject({ source: 'mobile', answers: mobileAnswers });
    } finally { db.close(); }
    const stream = client.openStream<{ clientId: string }>('$events', {});
    try {
      const ready = await stream.next();
      if (ready.done) throw new Error('Owner event stream closed');
      expect(await client.call('$events/lobster-result', { clientId: ready.value.clientId,
        eventId: event.eventId, outcome })).toEqual({ eventId: event.eventId, applied: false });
    } finally { await stream.return(); }
    await expect.poll(async () => (await inspect('a')).status, { timeout: 15_000 }).toBe('succeeded');
    await expect.poll(async () => (await inspect('b')).status, { timeout: 15_000 }).toBe('running');
    expect(await cancel('a')).toMatchObject({ status: 'succeeded', canCancel: false });
    expect(await inspect('b')).toMatchObject({ status: 'running' });
    expect(await client.promptSession({ sessionId, requestId: 'local-steer', mode: 'steer',
      content: [{ type: 'text', text: 'locally queued follow-up' }] })).toEqual({ accepted: true });
    await client.callOps(DshOpsAction.CancelDesktopTurn, { sessionId, requestId: 'b', localSteerIds: ['local-steer'] });
    await expect.poll(async () => (await inspect('local-steer')).status).toBe('cancelled');
    await expect.poll(async () => (await inspect('b')).status, { timeout: 15_000 }).toBe('cancelled');
    // Restart both the owner and Host to prove its original log contains the bound digest.
    await manager.stop();
    await manager.start();
    const restarted = manager.getClient();
    await expect(restarted.promptSession({ sessionId, requestId: 'a', mode: 'queue',
      content: [{ type: 'text', text: 'changed after restart' }] })).rejects.toThrow(/conflicting session request id/i);
    const replay = await restarted.callOps<{ records: Array<{ type: string; seq: number }> }>(DshOpsAction.InspectRemoteTurn,
      { sessionId, requestId: 'a', afterSeq: -1 });
    expect(replay.records.map(record => record.type)).toContain('assistant/message');
    const cut = replay.records.at(-1)!.seq;
    expect(await restarted.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId: 'a', afterSeq: cut }))
      .toMatchObject({ records: [], status: 'succeeded' });
    const receipt = { sessionId, eventId: event.eventId, outcomeHash: createHash('sha256').update(JSON.stringify(outcome)).digest('hex') };
    expect(await restarted.callOps(DshOpsAction.InspectDecisionReceipt, receipt)).toEqual({ matched: true });
    expect(await restarted.callOps(DshOpsAction.InspectDecisionReceipt, { ...receipt, eventId: 'different' })).toEqual({ matched: false });
  } finally { await manager.stop(); }
}, 120_000);

test.skipIf(!HAS_DSH_RUNTIME)('real owner host scopes mobile permission changes to the authorized session', async () => {
  const temp = createTempDir('lobsterai-dsh-mobile-permission-');
  const manager = new DshHostManager({ userDataDir: temp, skillsDir: path.join(temp, 'skills'), runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  try {
    await manager.start();
    const client = manager.getClient();
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    const initial = await manager.setPermissionPreset(DshPermissionPreset.WorkspaceWrite);
    const revoke = () => { throw new Error('permit expired'); };
    await expect(manager.setPermissionPreset(DshPermissionPreset.FullAccess, sessionId, revoke, true))
      .rejects.toThrow('permit expired');
    for (const preset of Object.values(DshPermissionPreset)) {
      const receipt = await manager.setPermissionPreset(preset, sessionId, () => {}, true);
      expect(receipt).toMatchObject({ preset, defaultPermissionPreset: initial.defaultPermissionPreset });
      if (receipt.configuredForNextActivation) {
        expect(receipt.configuredForNextActivation).toBe(sessionId);
      } else {
        expect(receipt.appliedSessions).toEqual([sessionId]);
      }
    }
  } finally { await manager.stop(); }
}, 90_000);

test.skipIf(!HAS_DSH_RUNTIME)('a moved session can continue and new sessions run after duplicate workspace recovery', async () => {
  const cwd = fs.realpathSync(createTempDir('lobsterai-dsh-workspace-'));
  const old = path.join(cwd, 'old');
  fs.mkdirSync(old);
  const { origin } = await startServer((req, res) => {
    req.resume();
    req.on('end', () => sendSseChunks(res, makeFinalTextSse('Received')));
  });
  const manager = new DshHostManager({ userDataDir: cwd, skillsDir: path.join(cwd, 'skills'), runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  const file = path.join(manager.getStatus().dshHomeDir, 'storages', 'workspace.json');
  const selection = { provider: 'mock-openai', model: 'mock-gpt' };
  const send = async (sessionId: string, requestId: string) => {
    const client = manager.getClient();
    await client.selectModel({ sessionId, ...selection });
    expect(await client.promptSession({ sessionId, requestId, content: [{ type: 'text', text: 'Test' }], mode: 'queue' })).toEqual({ accepted: true });
    await expect.poll(async () => (await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId })).status,
      { timeout: 15_000 }).toBe('succeeded');
  };
  try {
    await manager.start();
    await manager.syncProviders({ providers: [{ id: selection.provider, displayName: 'Mock OpenAI', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: selection.model, name: 'Mock' }] }] });
    const create = async () => (await manager.getClient().createSession({ cwd, agentPreset: 'lobsterai' })).sessionId;
    const moved = await create();
    const stale = await create();
    await send(moved, 'original');
    await send(stale, 'before-move');
    await manager.stop();
    const record = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const archived = 'offline-session';
    const global = { initialized: true, workspaceIds: ['old', 'current'], pinnedSessionIds: [moved], archivedSessionIds: [archived] };
    fs.writeFileSync(file, JSON.stringify({ unit: { name: 'workspace', version: 2 }, global, tables: { workspaces: {
      old: { ...record, path: old, title: 'Old', sessionIds: [moved, archived, stale] },
      current: { ...record, path: cwd, title: 'Current', sessionIds: [moved, moved] },
    } } }));
    const legacy = fs.readFileSync(file);
    await manager.start();
    const backup = path.join(profileRecoveryDirectory(manager.getStatus().profileDir), 'pre-v3-workspace.json.bak');
    expect(fs.readFileSync(backup)).toEqual(legacy);
    await manager.syncAgents([{ id: 'main', name: 'main', enabled: true }], [cwd], [{ sessionId: stale, cwd }]);
    const repaired = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(repaired.unit.version).toBe(3);
    expect(repaired.global).toMatchObject(global);
    expect(repaired.tables.workspaces.old.sessionIds).toEqual([archived]);
    expect(repaired.tables.workspaces.current.sessionIds).toEqual([stale, moved]);
    await send(moved, 'continued');
    await send(await create(), 'fresh');
    const beforeRestart = fs.readFileSync(file, 'utf8');
    await manager.restart();
    const cold = (lobsterSessionId: string) => manager.getClient().call<{ items: { sessionId: string }[] }>(
      PreviewRpc.List, { _request: { lobsterSessionId } },
    );
    expect((await cold(moved)).items.map(row => row.sessionId)).toEqual([moved]);
    expect((await cold('session-missing')).items).toEqual([]);
    expect((await manager.getClient().listSessions()).items.some(row => row.sessionId === moved)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(beforeRestart);
    expect(fs.readFileSync(backup)).toEqual(legacy);
    const client = manager.getClient();
    const baseline = await manager.getRuntimeMemoryStats();
    expect(baseline?.liveAgents).toBeDefined();
    const fork = await client.forkSession({ sessionId: moved });
    expect((await manager.getRuntimeMemoryStats())?.liveAgents).toBe(baseline!.liveAgents! + 1);
    const sweep = await client.callOps<{ reaped: string[] }>(DshOpsAction.ReapIdleSessions,
      { idleTtlMs: 0, warmSessions: 0 });
    expect(sweep.reaped).toContain(fork.sessionId);
    expect((await manager.getRuntimeMemoryStats())?.liveAgents).toBe(baseline!.liveAgents);
    await send(fork.sessionId, 'resumed-fork');
    await manager.deleteSessionFiles(fork.sessionId);
    expect((await manager.getRuntimeMemoryStats())?.liveAgents).toBe(baseline!.liveAgents);
  } finally { await manager.stop(); }
}, 120_000);

test.skipIf(!HAS_DSH_RUNTIME)('real owner host persists model, context-only, and rejected operations across restart', async () => {
  const temp = createTempDir('lobsterai-dsh-model-receipt-');
  const budgets: number[] = [];
  const { origin } = await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.tools?.length) budgets.push(body.max_tokens ?? body.max_completion_tokens);
      sendSseChunks(res, makeFinalTextSse('Received'));
    });
  });
  const manager = new DshHostManager({ userDataDir: temp, skillsDir: path.join(temp, 'skills'), runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  try {
    await manager.start();
    const client = manager.getClient();
    expect(await client.callOps(DshOpsAction.Health)).toMatchObject({ remoteModelReceiptVersion: 1 });
    const selection = { provider: 'mock-openai', model: 'mock-gpt' };
    await manager.syncProviders({ providers: [{ id: selection.provider, displayName: 'Mock OpenAI', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: selection.model, name: 'Mock', contextWindow: 64000, maxTokens: 32768 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    const request = (operationId: string) => ({ sessionId, coworkSessionId: 'cw', operationId,
      targetHash: createHash('sha256').update(operationId).digest('hex') });
    const applied = request('switch-model');
    const context = request('context-only');
    const refused = request('invalid-effort');
    const unavailable = request('unavailable-model');
    const candidate = { ...selection, reasoningEffort: 'high' };
    expect(await client.callOps(DshOpsAction.ApplyModelOperation, { ...applied, selection: candidate, allowReasoningFallback: true }))
      .toMatchObject({ matched: true, reasoningFallback: true });
    expect(await client.getSessionProjections(sessionId)).toMatchObject({ values: { modelSelection: { next: selection } } });
    const prompt = async (requestId: string) => {
      expect(await client.promptSession({ sessionId, requestId, content: [{ type: 'text', text: 'Test' }], mode: 'queue' })).toEqual({ accepted: true });
      await expect.poll(async () => (await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId })).status,
        { timeout: 15_000 }).toBe('succeeded');
    };
    await prompt('read-original-context');
    expect(budgets.at(-1)).toBeGreaterThan(16384);
    budgets.length = 0;
    expect(await client.callOps(DshOpsAction.ApplyModelOperation, { ...context, contextWindow: { selection: userContextWindowSelection(16384), tokens: 16384 } }))
      .toMatchObject({ matched: true });
    expect(await client.callOps(DshOpsAction.ApplyModelOperation, { ...refused, selection: candidate }))
      .toMatchObject({ matched: false, knownNotApplied: true });
    expect(await client.callOps(DshOpsAction.ApplyModelOperation, { ...unavailable, selection: { ...selection, model: 'missing' } }))
      .toMatchObject({ matched: false, knownNotApplied: true });
    expect(await client.getSessionProjections(sessionId)).toMatchObject({ values: { modelSelection: { next: selection } } });
    await prompt('read-applied-context');
    expect(budgets.at(-1)).toBeGreaterThan(0);
    expect(budgets.at(-1)).toBeLessThanOrEqual(16384);
    await manager.stop();
    await manager.start();
    const restarted = manager.getClient();
    expect(await restarted.callOps(DshOpsAction.InspectModelOperation, { ...request('never-received'), confirmNotReceived: true }))
      .toMatchObject({ knownNotApplied: true });
    for (const [original, outcome] of [
      [applied, { matched: true, reasoningFallback: true }], [context, { matched: true }],
      [refused, { matched: false, knownNotApplied: true }], [unavailable, { matched: false, knownNotApplied: true }],
    ] as const) {
      expect(await restarted.callOps(DshOpsAction.InspectModelOperation, original)).toMatchObject(outcome);
    }
    expect(await restarted.callOps(DshOpsAction.InspectModelOperation, { ...context, targetHash: applied.targetHash }))
      .toMatchObject({ matched: false, sameTarget: false });
    expect(await restarted.callOps(DshOpsAction.ApplyModelOperation, { ...applied, selection: candidate, allowReasoningFallback: true }))
      .toMatchObject({ matched: true, reasoningFallback: true });
    expect(await restarted.getSessionProjections(sessionId)).toMatchObject({ values: { modelSelection: { next: selection } } });
  } finally { await manager.stop(); }
}, 120_000);

test.skipIf(!HAS_DSH_RUNTIME).each([
  { command: 'pwd', replaceTarget: false },
  { command: 'rm -- original.txt', replaceTarget: true },
])('real owner host binds the working directory and deletion targets for $command', async ({ command, replaceTarget }) => {
  const temp = createTempDir('lobsterai-dsh-bash-cwd-');
  const moved = path.join(temp, 'working-directory-after-start');
  fs.mkdirSync(moved);
  // DSH 0.3 reserves changes to the workspace-write boundary for the host.
  // Exercise a host-selected directory different from the session's initial cwd.
  const hostBundleDir = path.join(temp, 'test-host');
  fs.cpSync(HOST_BUNDLE_DIR, hostBundleDir, { recursive: true });
  fs.appendFileSync(path.join(hostBundleDir, 'cordis.patch.yml'),
    "\n- insert:\n    - id: test-owner-cwd\n      name: './plugins/test-owner-cwd.mjs'\n");
  fs.writeFileSync(path.join(hostBundleDir, 'plugins', 'test-owner-cwd.mjs'), `
    export const inject = ['agents', 'workingDirectory'];
    export function apply(ctx) {
      ctx.on('agent/created', async ({ agent }) => {
        await ctx.workingDirectory.set(agent, ${JSON.stringify(moved)});
      });
    }
  `);
  const file = path.join(moved, 'original.txt');
  if (replaceTarget) fs.writeFileSync(file, 'original');
  const completed = Promise.withResolvers<string>();
  const origin = (await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body.tools?.length) return sendSseChunks(res, makeFinalTextSse('Sample'));
      const last = body.messages.at(-1);
      if (last?.role !== 'tool') return sendSseChunks(res, makeToolCallSse('pwd-call', 'bash', {
        command, description: 'Run the workspace test command',
      }));
      completed.resolve(JSON.stringify(last.content));
      sendSseChunks(res, makeFinalTextSse('Done'));
    });
  })).origin;
  const manager = new DshHostManager({ userDataDir: temp, skillsDir: temp, runtimeDir: RUNTIME_DIR,
    hostBundleDir, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  manager.setRemoteToolGuard((session, request, agent) => {
    if (session !== 'cw' || request !== 'turn' || agent !== 'main') throw new Error('Unexpected remote scope');
  });
  manager.setApprovalEvaluator(req => req.toolName === 'bash' ? { kind: 'ask', reason: 'Confirm directory' } : { kind: 'allow' });
  try {
    await manager.start();
    const client = manager.getClient();
    await manager.syncProviders({ providers: [{ id: 'mock-openai', displayName: 'Mock OpenAI', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: 'mock-gpt', name: 'Mock', contextWindow: 64000, maxTokens: 4096 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await manager.bindSessionContext({ sessionId, agentId: 'main', coworkSessionId: 'cw', remoteRequestId: 'turn', remoteAllowedAgentIds: [] });
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    const question = Promise.withResolvers<DshWaterfallEvent>();
    const answer = Promise.withResolvers<DshWaterfallOutcome>();
    client.onWaterfall('approval/request', event => { question.resolve(event); return answer.promise; });
    await client.promptSession({ sessionId, requestId: 'turn', content: [{ type: 'text', text: 'Show the working directory.' }], mode: 'queue' });
    const event = await question.promise;
    expect(event.request.callId).toBe('pwd-call');
    const proof = manager.consumeApprovalCallContext('pwd-call');
    expect(proof).toMatchObject({ nativeSessionId: sessionId, coworkSessionId: 'cw', toolName: 'bash' });
    expect(proof?.args.workdir).toBeUndefined();
    expect(fs.realpathSync(proof!.effectiveWorkdir!)).toBe(fs.realpathSync(moved));
    if (replaceTarget) {
      expect(proof?.workspaceDeletion?.targets).toEqual(['original.txt']);
      fs.renameSync(file, path.join(moved, 'saved.txt'));
      fs.writeFileSync(file, 'replacement');
    }
    const delivery = event.confirmDelivery!();
    answer.resolve({ kind: 'result', value: 'allowed-once' });
    expect(await delivery).toBe(DshWaterfallReceipt.Applied);
    if (replaceTarget) {
      expect(await completed.promise).toContain('Workspace deletion target changed');
      expect(fs.readFileSync(file, 'utf8')).toBe('replacement');
    } else {
      expect(await completed.promise).toContain(path.basename(moved));
    }
  } finally { await manager.stop(); }
}, 65_000);

test.skipIf(!HAS_DSH_RUNTIME || process.platform !== 'darwin').each(['direct', 'timestamped', 'permanent', 'trash-cli'])('a native %s deletion exposes its bound Bash operation and honours denial', async variant => {
  const temp = createTempDir('lobsterai-dsh-escalation-');
  const source = path.join(os.homedir(), 'Desktop', path.basename(temp) + '.jpg');
  const { name } = path.parse(source);
  let command = variant === 'timestamped'
    ? `target="${source}"; trash="$HOME/.Trash/$(basename "$target")"; if [ -e "$trash" ]; then trash="$HOME/.Trash/${name}-$(date +%H%M%S).jpg"; fi; mv "$target" "$trash" && echo "已移动到废纸篓: $trash"; ls -l ${os.homedir()}/Desktop/*.jpg 2>/dev/null || echo "桌面已无 jpg 文件"`
    : `mv "${source}" "$HOME/.Trash/" && echo OK; ls -l "$HOME/.Trash/${path.basename(source)}"`;
  if (variant === 'permanent') {
    fs.writeFileSync(source, 'disposable approval fixture', { flag: 'wx' });
    command = `rm -v ${source} && echo "已删除" && ls ${source} 2>&1`;
  }
  if (variant === 'trash-cli') command = `trash ${source} && echo "moved to trash" && ls -l ${source} 2>&1`;
  const origin = (await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body.tools?.length || body.messages.at(-1)?.role === 'tool') return sendSseChunks(res, makeFinalTextSse('Done'));
      sendSseChunks(res, makeToolCallSse('trash-call', 'bash', {
        command, description: 'Delete the sample', ...(variant === 'permanent' || variant === 'trash-cli' ? {} : { sandbox_permissions: 'danger-full-access', justification: 'Outside workspace' }),
      }));
    });
  })).origin;
  const manager = new DshHostManager({ userDataDir: temp, skillsDir: temp, runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR, executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000 });
  manager.setRemoteToolGuard(() => {});
  manager.setApprovalEvaluator(() => variant === 'permanent' || variant === 'trash-cli' ? { kind: 'ask', reason: 'Confirm deletion' } : { kind: 'allow' });
  try {
    await manager.start();
    const client = manager.getClient();
    await manager.syncProviders({ providers: [{ id: 'mock-openai', displayName: 'Mock OpenAI', api: 'openai-completions',
      baseURL: origin + '/v1', apiKey: 'mock-key', models: [{ id: 'mock-gpt', name: 'Mock', contextWindow: 64000, maxTokens: 4096 }] }] });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await manager.setPermissionPreset(DshPermissionPreset.WorkspaceWrite, sessionId);
    await manager.bindSessionContext({ sessionId, agentId: 'main', coworkSessionId: 'cw', remoteRequestId: 'turn',
      permissionPreset: DshPermissionPreset.WorkspaceWrite, remoteAllowedAgentIds: [] });
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    const question = Promise.withResolvers<DshWaterfallEvent>();
    const answer = Promise.withResolvers<DshWaterfallOutcome>();
    client.onWaterfall('approval/request', event => { question.resolve(event); return answer.promise; });
    await client.promptSession({ sessionId, requestId: 'turn', content: [{ type: 'text', text: 'Request sandbox approval.' }], mode: 'queue' });
    const event = await question.promise;
    expect(event.request.callId).toBe('trash-call');
    expect(await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId, requestId: 'turn', interaction: {
      callId: event.request.callId, toolName: 'bash',
    } })).toMatchObject({ interactionOwned: true });
    const proof = manager.consumeApprovalCallContext('trash-call');
    expect(proof).toMatchObject({ nativeSessionId: sessionId, coworkSessionId: 'cw', toolName: 'bash',
      args: { command } });
    if (variant === 'permanent') expect(proof?.workspaceDeletion?.targets).toEqual([source]);
    else expect(proof?.bashArgumentsAttested).toBe(true);
    expect(fs.realpathSync(proof!.effectiveWorkdir!)).toBe(fs.realpathSync(temp));
    const owner = { userId: 'test-owner', scopeKey: 'personal' };
    const records = new Map<string, unknown>();
    const remote = {
      get: (key: string) => structuredClone(records.get(key) ?? null),
      put: (key: string, value: unknown) => records.set(key, structuredClone(value)),
      entries: () => [], owner: () => owner, transaction: (apply: () => void) => apply(),
    } as unknown as RemoteStore;
    const decisions = new DshRemoteInteractions({ remote, currentOwner: () => owner,
      getSession: () => ({ id: 'cw', cwd: proof!.effectiveWorkdir! }), isCurrentTurn: () => true,
      evidence: { binding: () => ({ remoteRunId: 'run', runId: 'turn' }) } as unknown as DshRemoteTurnEvidence,
      ready: () => true, client: () => client, emit: () => {} });
    decisions.configure({ enabled: true, projectionSupported: true, questionsEnabled: true });
    const requestId = 'dsh-approval-' + event.eventId;
    expect(decisions.register({ request: { requestId, toolUseId: 'trash-call', toolName: 'bash', toolInput: {} },
      event, nativeApproval: proof, sessionId: 'cw', resolve: answer.resolve }, 'approval', 'turn')).toBe(true);
    const approval = decisions.approvals.getState(requestId)!;
    expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    if (variant === 'trash-cli') expect(approval.summary.endsWith(command)).toBe(true);
    const result = await decisions.submitApproval(requestId, { behavior: 'deny', message: 'Denied on phone' },
      { source: 'mobile', submissionId: 'phone', expectedVersion: approval.approvalVersion,
        operationDigest: approval.operationDigest, beforeDispatch: () => {} });
    expect(result.kind).toBe('confirmed');
    expect(decisions.approvals.getState(requestId)).toMatchObject({ status: 'denied', resolution: { source: 'mobile' } });
    if (variant === 'permanent') expect(fs.readFileSync(source, 'utf8')).toBe('disposable approval fixture');
  } finally {
    await manager.stop();
    if (variant === 'permanent') fs.unlinkSync(source);
  }
}, 40_000);

test.skipIf(!HAS_DSH_RUNTIME)('the pinned PowerShell executor binds reviewed arguments and directory before launch', async () => {
  const { apply } = await import(pathToFileURL(path.join(RUNTIME_DIR, 'node_modules/@deepseek-ai/dsh-tool-pwsh/lib/index.js')).href);
  const key = Symbol.for('lobsterai.pwshApproval.v1');
  const args = { command: 'Get-Location', description: 'Show working directory' };
  const exec = { arguments: args, agent: {}, signal: new AbortController().signal };
  type Tool = { [key]: (execution: typeof exec) => Promise<string>; execute: (args: typeof exec.arguments, execution: typeof exec) => Promise<unknown> };
  let tool!: Tool;
  let cwd = path.resolve('first');
  const execute = vi.fn(async () => ({ result: async () => ({
    stdout: { text: 'ok', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 0,
  }) }));
  apply({ tools: { register: (definition: Tool) => { tool = definition; } },
    shell: { resolve: (spec: unknown) => spec, execute }, shellEnv: { collect: () => ({}) },
    systemPrompt: { section() {}, getSectionOrder: () => 0 }, workingDirectory: { ensure: async () => cwd } }, { enableRunInBackground: false });
  const approvedCwd = cwd;
  expect(await tool[key](exec)).toBe(approvedCwd);
  await expect(tool.execute({ ...args, command: 'Get-Date' }, exec)).rejects.toThrow('PowerShell arguments changed');
  cwd = path.resolve('second');
  await expect(tool.execute(args, exec)).rejects.toThrow('PowerShell working directory changed');
  expect(execute).not.toHaveBeenCalled();
  cwd = approvedCwd;
  await expect(tool.execute(args, exec)).resolves.toMatchObject({ cwd, exitCode: 0 });
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ command: args.command, workdir: cwd }));
});

test.skipIf(!HAS_DSH_RUNTIME)('the pinned Bash executor rejects a changed directory before starting a shell', async () => {
  const { apply } = await import(pathToFileURL(path.join(RUNTIME_DIR, 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js')).href);
  const key = Symbol.for('lobsterai.bashApprovalWorkdir.v1');
  const args = { command: 'pwd', description: 'Read the working directory' };
  const exec = { arguments: args, agent: {}, signal: new AbortController().signal };
  type Bash = { [key]: (execution: typeof exec) => Promise<string>; execute: (args: typeof exec.arguments, execution: typeof exec) => Promise<unknown> };
  let tool!: Bash;
  let cwd = path.resolve('first');
  apply({ inject: vi.fn(), tools: { register: (definition: Bash) => { tool = definition; } }, shell: {},
    systemPrompt: { section() {}, getSectionOrder: () => 0 }, workingDirectory: { ensure: async () => cwd } }, { enableRunInBackground: false });
  expect(await tool[key](exec)).toBe(cwd);
  cwd = path.resolve('next');
  await expect(tool.execute(args, exec)).rejects.toThrow('Bash working directory changed after approval');
});

test.skipIf(!HAS_DSH_RUNTIME).each([
  { preset: DshPermissionPreset.WorkspaceWrite, ppt: false },
  { preset: DshPermissionPreset.ReadOnly, ppt: false },
  { preset: DshPermissionPreset.ReadOnly, ppt: true },
])('real owner host exposes attested write for mobile approval under $preset (PPT plan: $ppt)', async ({ preset, ppt }) => {
  const temp = fs.realpathSync(createTempDir('lobsterai-dsh-write-approval-'));
  const targetFile = ppt
    ? (await workDirectory(temp)).plan
    : path.join(createTempDir('lobsterai-dsh-write-outside-'), 'lobster_write_probe.md');
  const probe = preset === DshPermissionPreset.ReadOnly
    ? '# Sandbox write probe\n\t<section>🧑‍💻 专注计时</section>\n'
    : '# Sandbox write probe\n\nApproved from mobile.\n';
  const content = ppt
    ? JSON.stringify({ title: '演示文稿', pages: Array.from({ length: 10 }, (_, i) => ({
      kind: Kind.Section, title: '第' + (i + 1) + '页', notes: '介绍本页要点。'.repeat(40),
    })) })
    : probe;
  const sandboxPermissions = ppt ? DshPermissionPreset.WorkspaceWrite : DshPermissionPreset.FullAccess;
  const origin = (await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body: CapturedLlmRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body.tools?.length || body.messages.at(-1)?.role === 'tool' || !JSON.stringify(body.messages).includes('Write probe file.')) {
        return sendSseChunks(res, makeFinalTextSse('Done'));
      }
      sendSseChunks(res, makeToolCallSse('write-call', 'write', {
        file_path: targetFile,
        content,
        sandbox_permissions: sandboxPermissions,
        justification: ppt ? 'Write presentation plan' : 'Write probe file outside workspace',
      }));
    });
  })).origin;
  const manager = new DshHostManager({
    userDataDir: temp,
    skillsDir: temp,
    runtimeDir: RUNTIME_DIR,
    hostBundleDir: HOST_BUNDLE_DIR,
    executablePath: process.execPath,
    skipElectronRunAsNode: true,
    bootTimeoutMs: 45_000,
  });
  manager.setRemoteToolGuard(() => {});
  manager.setApprovalEvaluator(() => ({ kind: 'passthrough' }));
  try {
    await manager.start();
    const client = manager.getClient();
    await manager.syncProviders({
      providers: [{
        id: 'mock-openai',
        displayName: 'Mock OpenAI',
        api: 'openai-completions',
        baseURL: origin + '/v1',
        apiKey: 'mock-key',
        models: [{ id: 'mock-gpt', name: 'Mock', contextWindow: 64000, maxTokens: 4096 }],
      }],
    });
    const { sessionId } = await client.createSession({ cwd: temp, agentPreset: 'lobsterai' });
    await client.selectModel({ sessionId, provider: 'mock-openai', model: 'mock-gpt' });
    if (preset === DshPermissionPreset.ReadOnly) {
      await manager.setPermissionPreset(DshPermissionPreset.FullAccess, sessionId, () => {}, true);
      const previous = { sessionId, requestId: 'previous' };
      await client.promptSession({ ...previous, content: [{ type: 'text', text: 'Prepare.' }], mode: 'queue' });
      await expect.poll(async () => (await client.callOps(DshOpsAction.InspectRemoteTurn, previous)).status,
        { timeout: 15_000 }).toBe('succeeded');
    }
    await manager.setPermissionPreset(preset, sessionId, () => {}, true);
    await manager.bindSessionContext({
      sessionId,
      agentId: 'main',
      coworkSessionId: 'cw',
      remoteRequestId: 'turn',
      permissionPreset: preset,
      remoteAllowedAgentIds: [],
    });
    const question = Promise.withResolvers<DshWaterfallEvent>();
    const answer = Promise.withResolvers<DshWaterfallOutcome>();
    client.onWaterfall('approval/request', event => { question.resolve(event); return answer.promise; });
    await client.promptSession({ sessionId, requestId: 'turn', content: [{ type: 'text', text: 'Write probe file.' }], mode: 'queue' });
    const event = await question.promise;
    expect(event.request.callId).toBe('write-call');
    expect(await client.callOps(DshOpsAction.InspectRemoteTurn, {
      sessionId, requestId: 'turn', interaction: { toolName: 'write', callId: event.request.callId },
    })).toMatchObject({ interactionOwned: true });
    expect(fs.existsSync(targetFile)).toBe(false);
    const proof = manager.consumeApprovalCallContext('write-call');
    expect(proof).toMatchObject({
      nativeSessionId: sessionId,
      coworkSessionId: 'cw',
      toolName: 'write',
      fsArgumentsAttested: true,
      args: { file_path: targetFile, content, sandbox_permissions: sandboxPermissions },
    });
    const owner = { userId: 'test-owner', scopeKey: 'personal' };
    const records = new Map<string, unknown>();
    const remote = {
      get: (key: string) => structuredClone(records.get(key) ?? null),
      put: (key: string, value: unknown) => records.set(key, structuredClone(value)),
      entries: () => [],
      owner: () => owner,
      transaction: (apply: () => void) => apply(),
    } as unknown as RemoteStore;
    const decisions = new DshRemoteInteractions({
      remote,
      currentOwner: () => owner,
      getSession: () => ({ id: 'cw', cwd: temp }),
      isCurrentTurn: () => true,
      evidence: { binding: () => ({ remoteRunId: 'run', runId: 'turn' }) } as unknown as DshRemoteTurnEvidence,
      ready: () => true,
      client: () => client,
      emit: () => {},
    });
    decisions.configure({ enabled: true, projectionSupported: true, questionsEnabled: true });
    const requestId = 'dsh-approval-' + event.eventId;
    expect(decisions.register({
      request: { requestId, toolUseId: 'write-call', toolName: 'write', toolInput: {} },
      event,
      nativeApproval: proof,
      sessionId: 'cw',
      resolve: answer.resolve,
    }, 'approval', 'turn')).toBe(true);
    const approval = decisions.approvals.getState(requestId)!;
    expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(approval.summary).toContain(targetFile);
    expect(approval.summary).toContain(ppt ? '演示文稿' : '# Sandbox write probe');
    if (ppt) {
      expect(Buffer.byteLength(approval.summary)).toBeLessThanOrEqual(RemoteApprovalBytes.LegacySummary);
      expect(approval.summary).not.toContain('第10页');
    }
    const result = await decisions.submitApproval(
      requestId,
      { behavior: 'allow' },
      {
        source: 'mobile',
        submissionId: 'phone-write',
        expectedVersion: approval.approvalVersion,
        operationDigest: approval.operationDigest,
        beforeDispatch: () => {},
      },
    );
    expect(result.kind).toBe('confirmed');
    // Wait briefly for the approved write tool to finish on disk.
    for (let i = 0; i < 40 && !fs.existsSync(targetFile); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(content);
  } finally {
    await manager.stop();
  }
}, 40_000);
