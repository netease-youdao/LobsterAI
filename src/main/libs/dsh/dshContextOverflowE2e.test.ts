import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

import {
  classifyErrorKey,
  ContextOverflowFailureCode,
  CoworkErrorI18nKey,
} from '../../../common/coworkErrorClassify';
import { DshPermissionPreset, DshSearchPolicy } from '../../../shared/dshEngine/hostConstants';
import {
  LobsterAIRequestCapability,
  ModelThinkingLevel,
  OpenClawProviderId,
  OpenClawThinkingLevel,
} from '../../../shared/providers';
import { DshRuntimeAdapter } from '../agentEngine/dshRuntimeAdapter';
import { DshStreamDropFailureCode } from '../agentEngine/dshTurnFailure';
import { DshHostManager } from './dshHostManager';
import { buildDshProvidersPayload } from './dshProviderSync';

const ROOT_DIR = process.cwd();
const RUNTIME_DIR = path.join(ROOT_DIR, 'vendor', 'dsh-runtime', 'current');
const HOST_BUNDLE_DIR = path.join(ROOT_DIR, 'dsh-bundles', 'lobsterai-host');
const HAS_DSH_RUNTIME =
  process.platform !== 'win32'
  && fs.existsSync(path.join(RUNTIME_DIR, 'lib', 'bin.js'))
  && fs.existsSync(path.join(HOST_BUNDLE_DIR, 'package.json'));

interface CapturedGatewayCall {
  sessionHeader: string;
  model: string;
  messages: Array<{ role?: string; content?: unknown }>;
  tools?: unknown[];
  maxTokens?: number;
  maxTokensField?: string;
  lobsteraiOptions?: { version?: number; thinking?: { level?: string } };
  isCompaction: boolean;
}

type GatewayResponder = (
  call: CapturedGatewayCall,
  res: http.ServerResponse,
) => void;

function sendSse(
  res: http.ServerResponse,
  params: {
    model: string;
    text: string;
    reasoning?: string;
    toolCall?: { id: string; name: string; arguments: string };
    promptTokens: number;
    completionTokens?: number;
    finishReason?: string;
  },
): void {
  const base = {
    id: `chatcmpl-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: params.model,
  };
  const toolCalls = params.toolCall && [{
    index: 0, id: params.toolCall.id, type: 'function',
    function: { name: params.toolCall.name, arguments: params.toolCall.arguments },
  }];
  const payloads: Array<Record<string, unknown> | '[DONE]'> = [
    {
      ...base,
      choices: [{ index: 0, delta: { role: 'assistant', content: params.text, reasoning_content: params.reasoning, tool_calls: toolCalls }, finish_reason: null }],
    },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: params.finishReason ?? 'stop' }],
      usage: {
        prompt_tokens: params.promptTokens,
        completion_tokens: params.completionTokens ?? 40,
        total_tokens: params.promptTokens + (params.completionTokens ?? 40),
      },
    },
    '[DONE]',
  ];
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

function sendContextLengthHttp400(res: http.ServerResponse): void {
  res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({
    error: {
      message: 'This model\'s maximum context length is exceeded (context_length_exceeded).',
      type: 'invalid_request_error',
      code: 'context_length_exceeded',
    },
  }));
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
      ? (part as { text: string }).text
      : ''))
    .join('\n');
}

function isCompactionRequest(messages: Array<{ role?: string; content?: unknown }>): boolean {
  const last = messages[messages.length - 1];
  if (!last) return false;
  const text = extractMessageText(last.content);
  return text.includes('compaction engine for this AI coding assistant')
    || text.includes('being compacted incrementally')
    || text.includes('final segment (');
}

interface TurnRunResult {
  turnEndReason: Record<string, unknown> | null;
  assistantTexts: string[];
  toolCallCount: number;
  compactionEvents: Array<{ type: string; hasError: boolean; error?: unknown }>;
}

async function runPromptTurn(
  manager: DshHostManager,
  sessionId: string,
  text: string,
  requestId: string,
  expectedTurn = 1,
  timeoutMs = 20_000,
): Promise<TurnRunResult> {
  const client = manager.getClient();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`Turn ${requestId} (turn=${expectedTurn}) timed out`)), timeoutMs);
  const assistantTexts: string[] = [];
  let toolCallCount = 0;
  const compactionEvents: Array<{ type: string; hasError: boolean; error?: unknown }> = [];
  let turnEndReason: Record<string, unknown> | null = null;

  try {
    const stream = client.followSession<Record<string, unknown>>(
      { address: { kind: 'session', sessionId }, assistantStream: true, activate: true },
      ac.signal,
    );

    const streamTask = (async () => {
      for await (const frame of stream) {
        if (frame.type !== 'event') continue;
        const ev = frame.event as { type?: string; data?: Record<string, unknown> } | undefined;
        if (!ev?.type) continue;
        const evTurn = typeof ev.data?.turn === 'number' ? ev.data.turn : undefined;
        if (evTurn !== undefined && evTurn !== expectedTurn) continue;

        if (ev.type === 'assistant/message') {
          const msg = ev.data?.message as { content?: unknown } | undefined;
          const msgText = extractMessageText(msg?.content ?? ev.data?.content);
          if (msgText) assistantTexts.push(msgText);
        } else if (ev.type === 'tool/call') {
          toolCallCount++;
        } else if (ev.type === 'compaction/start' || ev.type === 'compaction/end') {
          const err = ev.data?.error;
          compactionEvents.push({
            type: ev.type,
            hasError: err !== undefined && err !== null,
            ...(err !== undefined ? { error: err } : {}),
          });
        } else if (ev.type === 'turn/end') {
          turnEndReason = (ev.data?.reason as Record<string, unknown>) ?? null;
          break;
        }
      }
    })();

    // Yield one tick so `session/follow` opens before `session/prompt` fires.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await client.promptSession({
      sessionId,
      requestId,
      content: [{ type: 'text', text }],
      mode: 'queue',
    });
    await streamTask;
  } finally {
    clearTimeout(timer);
    ac.abort();
  }

  return { turnEndReason, assistantTexts, toolCallCount, compactionEvents };
}

describe.skipIf(!HAS_DSH_RUNTIME)('Real DSH Runtime E2E: context overflow & LobsterCompactionEngine', () => {
  let tempRoot = '';
  let workspaceDir = '';
  let server: http.Server | null = null;
  let origin = '';
  let manager: DshHostManager | null = null;

  const respondersByCoworkSession = new Map<string, GatewayResponder>();
  const callsByCoworkSession = new Map<string, CapturedGatewayCall[]>();

  const flexibleThinkingConfig = {
    defaultLevel: 'high',
    options: [
      { level: 'off', openclawLevel: 'off' },
      { level: 'low', openclawLevel: 'low' },
      { level: 'medium', openclawLevel: 'medium' },
      { level: 'high', openclawLevel: 'high' },
    ],
  };

  const buildProvidersPayload = (editableCustomWindow = 200_000) => ({
    providers: [
      {
        id: 'lobsterai-server',
        displayName: 'LobsterAI Plan',
        api: 'openai-completions',
        // Both fixture routes terminate at our test gateway, which keys its responders by session.
        planProxyOrigin: origin,
        baseURL: `${origin}/v1`,
        apiKey: 'mock-plan-key',
        models: [
          {
            id: 'deepseek-flash',
            name: 'DeepSeek V4.1 Flash',
            contextWindow: 400_000,
            maxTokens: 16_384,
            supportsThinking: true,
            requestOptionsVersion: 1,
            thinkingConfig: flexibleThinkingConfig,
            contextWindows: [
              { id: '400k', label: '400K', contextWindow: 400_000 },
              { id: '600k', label: '600K', contextWindow: 600_000 },
              { id: '800k', label: '800K', contextWindow: 800_000 },
              { id: '1m', label: '1M', contextWindow: 1_000_000 },
            ],
          },
          {
            id: 'deepseek-flash-no-presets',
            name: 'DeepSeek Flash Without Presets',
            contextWindow: 400_000,
            maxTokens: 16_384,
          },
          {
            id: 'deepseek-pro',
            name: 'DeepSeek Pro 200K',
            contextWindow: 200_000,
            maxTokens: 16_384,
          },
          {
            id: 'qwen4-max',
            name: 'Qwen4 Max',
            contextWindow: 400_000,
            maxTokens: 16_384,
            supportsThinking: true,
            requestOptionsVersion: 1,
            thinkingConfig: flexibleThinkingConfig,
            contextWindows: [
              { id: '400k', label: '400K', contextWindow: 400_000 },
              { id: '600k', label: '600K', contextWindow: 600_000 },
              { id: '800k', label: '800K', contextWindow: 800_000 },
              { id: '1m', label: '1M', contextWindow: 1_000_000 },
            ],
          },
          {
            id: 'deepseek-1m',
            name: 'DeepSeek 1M',
            contextWindow: 1_000_000,
            maxTokens: 16_384,
            supportsThinking: true,
            requestOptionsVersion: 1,
            thinkingConfig: flexibleThinkingConfig,
          },
          {
            id: 'deepseek-small-20k',
            name: 'DeepSeek Small 20K',
            contextWindow: 20_000,
            maxTokens: 2048,
            supportsThinking: true,
            requestOptionsVersion: 1,
            thinkingConfig: flexibleThinkingConfig,
          },
        ],
      },
      {
        id: 'custom-proxy',
        displayName: 'Unknown Third-Party Proxy',
        api: 'openai-completions',
        // Both fixture routes terminate at our test gateway, which keys its responders by session.
        planProxyOrigin: origin,
        baseURL: `${origin}/v1`,
        apiKey: 'mock-proxy-key',
        models: [
          {
            id: 'proxy-200k',
            name: 'Proxy 200K',
            contextWindow: 200_000,
            maxTokens: 8192,
          },
          {
            id: 'custom-128k-8k',
            name: 'Custom 128K / 8K',
            contextWindow: 128_000,
            maxTokens: 8192,
          },
          {
            id: 'custom-128k-64k',
            name: 'Custom 128K / 64K',
            contextWindow: 128_000,
            maxTokens: 65_536,
          },
          {
            id: 'custom-64k-64k',
            name: 'Custom 64K / 64K',
            contextWindow: 64_000,
            maxTokens: 64_000,
          },
          {
            id: 'custom-32k-16k',
            name: 'Custom 32K / 16K',
            contextWindow: 32_000,
            maxTokens: 16_384,
          },
          {
            id: 'custom-16k-8k',
            name: 'Custom 16K / 8K',
            contextWindow: 16_000,
            maxTokens: 8192,
          },
          {
            id: 'custom-8k-auto',
            name: 'Custom 8K / Auto',
            contextWindow: 8_192,
          },
          {
            id: 'custom-100k-zh',
            name: 'Custom 100K Chinese',
            contextWindow: 100_000,
            maxTokens: 8192,
          },
          {
            id: 'custom-editable',
            name: 'Custom Editable Window',
            contextWindow: editableCustomWindow,
            maxTokens: 8192,
          },
        ],
      },
    ],
  });

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-overflow-e2e-'));
    const userDataDir = path.join(tempRoot, 'userData');
    const skillsDir = path.join(tempRoot, 'skills');
    workspaceDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(raw) as {
          model?: string;
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: unknown[];
          max_tokens?: number;
          max_completion_tokens?: number;
          lobsterai_options?: { version?: number; thinking?: { level?: string } };
        };
        const sessionHeader = String(req.headers['x-lobsterai-session'] ?? req.headers['x-test-session'] ?? '');
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const call: CapturedGatewayCall = {
          sessionHeader,
          model: String(body.model ?? ''),
          messages,
          tools: Array.isArray(body.tools) ? body.tools : undefined,
          maxTokens: body.max_tokens ?? body.max_completion_tokens,
          maxTokensField: body.max_completion_tokens !== undefined
            ? 'max_completion_tokens'
            : body.max_tokens !== undefined ? 'max_tokens' : undefined,
          lobsteraiOptions: body.lobsterai_options,
          isCompaction: isCompactionRequest(messages),
        };
        const list = callsByCoworkSession.get(sessionHeader) ?? [];
        list.push(call);
        callsByCoworkSession.set(sessionHeader, list);

        let responder: GatewayResponder | undefined;
        for (const [key, handler] of respondersByCoworkSession.entries()) {
          if (key === sessionHeader) {
            responder = handler;
            break;
          }
        }
        if (typeof responder !== 'function') {
          sendSse(res, { model: call.model, text: 'default-ok', promptTokens: 500 });
          return;
        }
        responder(call, res);
      });
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind mock gateway port');
    }
    origin = `http://127.0.0.1:${addr.port}`;

    manager = new DshHostManager({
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
    await manager.start();

    await manager.syncProviders(buildProvidersPayload());
  }, 45_000);

  afterAll(async () => {
    if (manager) {
      await manager.stop().catch(() => undefined);
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  async function createBoundSession(params: {
    coworkSessionId: string;
    provider: string;
    model: string;
    contextWindowSelection?: string | null;
    contextWindowOverride?: number | null;
    reasoningEffort?: string;
    responder: GatewayResponder;
  }): Promise<string> {
    respondersByCoworkSession.set(params.coworkSessionId, params.responder);
    callsByCoworkSession.set(params.coworkSessionId, []);
    const client = manager!.getClient();
    const created = await client.createSession({ cwd: workspaceDir, agentPreset: 'lobsterai' });
    await manager!.bindSessionContext({
      sessionId: created.sessionId,
      agentId: 'main',
      coworkSessionId: params.coworkSessionId,
      userQuestionsDisabled: true,
      executionMode: 'auto',
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
      ...(params.contextWindowSelection !== undefined ? { contextWindowSelection: params.contextWindowSelection } : {}),
      ...(params.contextWindowOverride !== undefined ? { contextWindowOverride: params.contextWindowOverride } : {}),
    });
    await client.selectModel({
      sessionId: created.sessionId,
      provider: params.provider,
      model: params.model,
      ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
    });
    return created.sessionId;
  }

  test('Scenario 1: 1M slider selection accepts 410K stop response on first try and completes follow-up (including explicit override reconciliation)', async () => {
    // 1a: Named 1M slider selection with server-authorized contextWindows.
    const sid1a = await createBoundSession({
      coworkSessionId: 'cw-s1a',
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      contextWindowSelection: '1m',
      responder: (call, res) => {
        sendSse(res, {
          model: call.model,
          text: '1M slider response succeeded cleanly.',
          promptTokens: 410_000,
        });
      },
    });

    const turn1 = await runPromptTurn(manager!, sid1a, 'Analyze long repo', 'req-s1a-1');
    expect(turn1.turnEndReason?.kind).toBe('completed');
    expect(turn1.assistantTexts.join('')).toContain('1M slider response succeeded cleanly.');
    expect(turn1.compactionEvents).toHaveLength(0);

    const turn2 = await runPromptTurn(manager!, sid1a, '出了什么问题', 'req-s1a-2', 2);
    expect(turn2.turnEndReason?.kind).toBe('completed');
    expect(turn2.compactionEvents).toHaveLength(0);

    // 1b: Explicit contextWindowOverride=1_000_000 when model lacks contextWindows array.
    const sid1b = await createBoundSession({
      coworkSessionId: 'cw-s1b',
      provider: 'lobsterai-server',
      model: 'deepseek-flash-no-presets',
      contextWindowOverride: 1_000_000,
      responder: (call, res) => {
        sendSse(res, {
          model: call.model,
          text: 'Reconciled override response succeeded.',
          promptTokens: 410_000,
        });
      },
    });
    const turn1b = await runPromptTurn(manager!, sid1b, 'Analyze with explicit override', 'req-s1b-1');
    expect(turn1b.turnEndReason?.kind).toBe('completed');
    expect(turn1b.assistantTexts.join('')).toContain('Reconciled override response succeeded.');
    expect(turn1b.compactionEvents).toHaveLength(0);
  }, 40_000);

  test('Scenario 2: 400K default blocks 426K single-turn surge locally with 0 upstream HTTP calls and 0 wasted history compactions', async () => {
    const cwId = 'cw-s2';
    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, {
            model: call.model,
            text: '## Primary Request and Intent\n- Prior short Q&A.\n## Key Technical Concepts\n- (none)\n## Files and Code\n- (none)\n## Errors and Fixes\n- (none)\n## Pending Jobs\n- (none)\n## Current Work\n- (none)\n## Next Step\n- (none)\n## Critical Context\n- (none)',
            promptTokens: 1_200,
          });
          return;
        }
        sendSse(res, { model: call.model, text: 'Turn 1 complete.', promptTokens: 2_000 });
      },
    });

    const turn1 = await runPromptTurn(manager!, sid, `Initial detailed context ${'c'.repeat(4_000)}`, 'req-s2-1');
    expect(turn1.turnEndReason?.kind).toBe('completed');
    const callsAfterTurn1 = (callsByCoworkSession.get(cwId) ?? []).filter((c) => !c.isCompaction).length;
    expect(callsAfterTurn1).toBe(1);

    // ~426K estimated tokens (656K CJK chars * 0.65) under the unified lightweight preflight estimator.
    const hugeInput = '中文超大文档记录测试。'.repeat(59_700);
    const turn2 = await runPromptTurn(manager!, sid, hugeInput, 'req-s2-2', 2);
    expect(turn2.turnEndReason?.kind).toBe('error');
    const errObj = turn2.turnEndReason?.error as { code?: string; message?: string } | undefined;
    expect(errObj?.code).toBe(ContextOverflowFailureCode.ContextWindowExceeded);
    expect(classifyErrorKey(errObj?.message ?? '')).toBe(CoworkErrorI18nKey.InputTooLong);
    // Incoming preflight runs BEFORE pressure compaction: Turn 2 alone already exceeds 400K,
    // so it rejects immediately without wasting a prior-history compaction call or touching Turn 1.
    expect(turn2.compactionEvents).toHaveLength(0);

    // Main-turn upstream HTTP calls must still be 1 (ZERO HTTP calls spent on the oversized Turn 2!),
    // and ZERO compaction HTTP calls were spent summarizing Turn 1.
    const mainCallsAfterTurn2 = (callsByCoworkSession.get(cwId) ?? []).filter((c) => !c.isCompaction).length;
    expect(mainCallsAfterTurn2).toBe(1);
    const compactionCalls = (callsByCoworkSession.get(cwId) ?? []).filter((c) => c.isCompaction);
    expect(compactionCalls).toHaveLength(0);
  }, 40_000);

  test('preflight uses the replacement persona and compaction rebuilds only the active instructions', async () => {
    const coworkSessionId = 'cw-prompt-sections';
    const sessionId = await createBoundSession({
      coworkSessionId, provider: 'lobsterai-server', model: 'deepseek-small-20k',
      responder: (call, res) => sendSse(res, {
        model: call.model, text: call.isCompaction ? 'Prior conversation summary.' : 'Done.', promptTokens: 2_000,
      }),
    });
    const setPersona = (customSystemPrompt: string) => manager!.bindSessionContext({
      sessionId, coworkSessionId, agentId: 'main', customSystemPrompt,
    });
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    await setPersona('Original persona A.');
    await runPromptTurn(manager!, sessionId, 'Begin', 'req-sections-1');
    expect(JSON.stringify(calls[0].messages)).toContain('Original persona A.');

    await setPersona('过长的角色说明'.repeat(8_000));
    const rejected = await runPromptTurn(manager!, sessionId, 'Do not enqueue this again', 'req-sections-2', 2);
    expect(rejected.turnEndReason?.error).toMatchObject({ code: ContextOverflowFailureCode.ContextWindowExceeded });
    expect(calls).toHaveLength(1);
    expect(rejected.compactionEvents).toHaveLength(0);

    await setPersona('Replacement persona B.');
    const resumed = await runPromptTurn(manager!, sessionId, 'Resume', 'req-sections-3', 3);
    expect(resumed.turnEndReason?.kind).toBe('completed');
    expect(JSON.stringify(calls.at(-1)?.messages)).not.toContain('Do not enqueue this again');
    const compact = await manager!.getClient().executeCommand({ agentId: sessionId, line: '/compact' });
    expect(compact?.result).toMatchObject({ kind: 'success' });
    await runPromptTurn(manager!, sessionId, 'Continue', 'req-sections-4', 4);
    const final = JSON.stringify(calls.at(-1)?.messages);
    expect(final).toContain('Replacement persona B.');
    expect(final).not.toContain('Original persona A.');
    expect(final).not.toContain('过长的角色说明');
  }, 40_000);

  test('Scenario 3: multi-turn overflow triggers Map-Reduce chunked summarization with downgraded compaction thinking level and completes turn', async () => {
    const cwId = 'cw-s3';
    let mainCallsOnTurn3 = 0;
    let summaryCalls = 0;

    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-small-20k',
      reasoningEffort: 'off',
      responder: (call, res) => {
        if (call.isCompaction) {
          if (++summaryCalls === 2) {
            sendSse(res, { model: call.model, text: 'An unfinished summary', finishReason: 'length', promptTokens: 3_000 });
            return;
          }
          sendSse(res, {
            model: call.model,
            text: [
              '## Primary Request and Intent',
              '- Build context overflow fix.',
              '## Key Technical Concepts',
              '- Map-Reduce compaction.',
              '## Files and Code',
              '- compaction-engine.mjs',
              '## Errors and Fixes',
              '- Overflow recovered.',
              '## Pending Jobs',
              '- Finish turn 3.',
              '## Current Work',
              '- Answering turn 3.',
              '## Next Step',
              '- Reply to user.',
              '## Critical Context',
              '- Compact checkpoint.',
            ].join('\n'),
            promptTokens: 3_000,
          });
          return;
        }
        const hasTurn3Marker = call.messages.some(
          (m) => m.role === 'user' && extractMessageText(m.content).includes('TRIGGER_OVERFLOW_TURN_3'),
        );
        if (hasTurn3Marker) {
          mainCallsOnTurn3 += 1;
          if (mainCallsOnTurn3 === 1) {
            sendContextLengthHttp400(res);
            return;
          }
          sendSse(res, {
            model: call.model,
            text: 'Recovered after chunked compaction!',
            promptTokens: 4_000,
          });
          return;
        }
        // Keep Turn 1 & Turn 2 below 20K pre-step pressure so Turn 3 explicitly hits overflow recovery.
        sendSse(res, { model: call.model, text: `Ack: ${'r'.repeat(400)}`, promptTokens: 4_000 });
      },
    });

    // Build two large turns (~12K total chars each? No, ~24K chars = ~6K tokens each -> 12K+ total,
    // which plus system prompt & tools exceeds 20K * 0.85 - 2048 = 14,952 safeSingleShotBudget!).
    const t1 = await runPromptTurn(manager!, sid, `Turn 1 payload: ${'a'.repeat(24_000)}`, 'req-s3-1');
    expect(t1.turnEndReason?.kind).toBe('completed');
    const t2 = await runPromptTurn(manager!, sid, `Turn 2 payload: ${'b'.repeat(24_000)}`, 'req-s3-2', 2);
    expect(t2.turnEndReason?.kind).toBe('completed');

    const t3 = await runPromptTurn(manager!, sid, 'TRIGGER_OVERFLOW_TURN_3 summarize status', 'req-s3-3', 3);
    expect(t3.turnEndReason?.kind).toBe('completed');
    expect(t3.assistantTexts.join('')).toContain('Recovered after chunked compaction!');

    const allCalls = callsByCoworkSession.get(cwId) ?? [];
    const compactionCalls = allCalls.filter((c) => c.isCompaction);
    expect(compactionCalls.length).toBeGreaterThanOrEqual(3);
    // The length-limited call retries with exactly its own source messages.
    expect(compactionCalls[2].messages.slice(0, -1)).toEqual(compactionCalls[1].messages.slice(0, -1));
    expect(extractMessageText(compactionCalls[2].messages.at(-1)?.content)).toContain('The previous summary hit its output limit');
    // Every compaction call must downgrade thinking from defaultLevel 'high' to 'off'!
    for (const cCall of compactionCalls) {
      expect(cCall.lobsteraiOptions?.thinking?.level).toBe('off');
    }
  }, 40_000);

  test.each([true, false])('reuses a completed summary after host restart (interrupt second chunk first: %s)', async (interrupt) => {
    const cwId = `cw-durable-compaction-${interrupt}`;
    const finalSummary = 'Consolidated checkpoint: preserve the violet project.';
    const partialSummary = 'Rolling checkpoint: retain the violet project.';
    const chunks: string[] = [];
    const secondRequest = Promise.withResolvers<void>();
    let seedReply = true;
    const sid = await createBoundSession({
      coworkSessionId: cwId, provider: 'lobsterai-server', model: 'deepseek-small-20k',
      responder: (call, res) => {
        if (!call.isCompaction) {
          sendSse(res, { model: call.model, text: seedReply ? 'a'.repeat(100_000) : 'OK',
            promptTokens: seedReply ? 18_500 : 2_000 });
          seedReply = false;
          return;
        }
        const instruction = extractMessageText(call.messages.at(-1)?.content);
        chunks.push(instruction);
        if (interrupt && chunks.length === 2) {
          secondRequest.resolve();
          return;
        }
        sendSse(res, { model: call.model, text: instruction.includes('final segment') ? finalSummary : partialSummary,
          promptTokens: 2_000 });
      },
    });
    const seed = await runPromptTurn(manager!, sid, 'Record project history', 'seed-long-history');
    expect(seed.turnEndReason?.kind).toBe('completed');
    const restartHost = async () => {
      await manager!.stop();
      await manager!.start();
      await manager!.syncProviders(buildProvidersPayload());
      await manager!.bindSessionContext({
        sessionId: sid, agentId: 'main', coworkSessionId: cwId, permissionPreset: DshPermissionPreset.WorkspaceWrite,
        executionMode: 'auto', userQuestionsDisabled: true,
      });
    };
    let turn = 2;
    if (interrupt) {
      const interrupted = runPromptTurn(manager!, sid, 'Continue', 'interrupt-compaction', turn++);
      await Promise.race([secondRequest.promise, interrupted.then(() => { throw new Error('Expected a second summary request'); })]);
      expect((await manager!.getClient().cancelSession(sid)).accepted).toBe(true);
      await interrupted;
      await restartHost();
    }
    const completed = await runPromptTurn(manager!, sid, 'Continue', 'finish-compaction', turn++);
    expect(completed.turnEndReason?.kind).toBe('completed');
    expect(chunks.at(-1)).toContain('final segment');
    if (interrupt) {
      expect(chunks[1]).toMatch(/^This is segment 2 of /);
      expect(chunks[2]).toMatch(/^This is segment 2 of /);
      expect(chunks.filter(chunk => chunk.startsWith('This is segment 1 of '))).toHaveLength(1);
      const resumed = callsByCoworkSession.get(cwId)!.filter(call => call.isCompaction)[2];
      expect(resumed.messages.some(message => extractMessageText(message.content).includes(partialSummary))).toBe(true);
    }
    await restartHost();
    const calls = callsByCoworkSession.get(cwId)!;
    const beforeContinue = calls.length;
    const next = await runPromptTurn(manager!, sid, 'Continue the project', 'after-restart', turn);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(calls.slice(beforeContinue)).toHaveLength(1);
    const prompt = calls[beforeContinue].messages.map(message => extractMessageText(message.content)).join(' ');
    expect(prompt).toContain(finalSummary);
    expect(prompt).not.toContain('a'.repeat(1_000));
  }, 40_000);

  test('retries a rejected final summary without repeating accepted intermediate chunks', async () => {
    const cwId = 'cw-rejected-final-summary';
    let intermediateCalls = 0;
    let finalCalls = 0;
    const sid = await createBoundSession({
      coworkSessionId: cwId, provider: 'lobsterai-server', model: 'deepseek-flash',
      responder: (call, res) => {
        let text = 'OK';
        if (call.isCompaction) {
          if (extractMessageText(call.messages.at(-1)?.content).includes('final segment')) {
            finalCalls++;
            text = finalCalls === 1 ? 'oversized summary '.repeat(30_000) : 'Accepted final summary';
          } else {
            intermediateCalls++;
            text = 'Intermediate summary';
          }
        }
        sendSse(res, { model: call.model, text, promptTokens: 2_000 });
      },
    });
    expect((await runPromptTurn(manager!, sid, 'source material '.repeat(20_000), 'seed')).turnEndReason?.kind).toBe('completed');
    await manager!.bindSessionContext({
      sessionId: sid, coworkSessionId: cwId, agentId: 'main', contextWindowOverride: 64_000,
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
    });
    const compact = () => manager!.getClient().executeCommand({ agentId: sid, line: '/compact' });
    // Retry the same idle-session range so its input and chunk boundaries stay identical.
    expect((await compact())?.result?.kind).toBe('error');
    expect(finalCalls).toBe(1);
    const acceptedChunks = intermediateCalls;
    expect(acceptedChunks).toBeGreaterThan(0);
    expect((await compact())?.result?.kind).toBe('success');
    expect(finalCalls).toBe(2);
    expect(intermediateCalls).toBe(acceptedChunks);
    const next = await runPromptTurn(manager!, sid, 'Continue', 'after-retry', 2);
    expect(next.turnEndReason?.kind).toBe('completed');
    const prompt = callsByCoworkSession.get(cwId)!.at(-1)!.messages;
    expect(prompt.some(message => extractMessageText(message.content).includes('Accepted final summary'))).toBe(true);
  });

  test('an explicit off rejection retries the same summary at an allowed level and preserves the conversation effort', async () => {
    const cwId = 'cw-summary-reasoning';
    let mainCalls = 0;
    const sid = await createBoundSession({
      coworkSessionId: cwId, provider: 'lobsterai-server', model: 'deepseek-small-20k', reasoningEffort: 'high',
      responder: (call, res) => {
        if (call.isCompaction && call.lobsteraiOptions?.thinking?.level === 'off') {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: '1210', message: '该模型始终思考，不支持关闭思考；请使用 low、high 或 max。' } }));
        } else if (call.isCompaction) {
          sendSse(res, { model: call.model, text: 'Saved history', promptTokens: 2_000 });
        } else if (++mainCalls === 1) {
          sendSse(res, { model: call.model, text: 'Historical reply '.repeat(450), promptTokens: 18_500 });
        } else {
          sendSse(res, { model: call.model, text: 'continued', promptTokens: 2_000 });
        }
      },
    });
    expect((await runPromptTurn(manager!, sid, 'Start a long session', 'req-effort-1')).turnEndReason?.kind).toBe('completed');
    const next = await runPromptTurn(manager!, sid, 'Continue history', 'req-effort-2', 2);
    expect(next.compactionEvents.some(event => event.type === 'compaction/end' && !event.hasError)).toBe(true);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(next.assistantTexts.join('')).toContain('continued');
    const calls = callsByCoworkSession.get(cwId) ?? [];
    const summaries = calls.filter(call => call.isCompaction);
    expect(summaries[0].lobsteraiOptions?.thinking?.level).toBe('off');
    expect(summaries[1].messages).toEqual(summaries[0].messages);
    expect(summaries.slice(1).every(call => call.lobsteraiOptions?.thinking?.level === 'low')).toBe(true);
    expect(calls.filter(call => !call.isCompaction).map(call => call.lobsteraiOptions?.thinking?.level))
      .toEqual(['high', 'high']);
  }, 40_000);

  test('a persistently truncated pressure summary is not restarted on overflow, and the next prompt can recover', async () => {
    const cwId = 'cw-summary-length';
    let truncate = true;
    let mainCalls = 0;
    const sid = await createBoundSession({
      coworkSessionId: cwId, provider: 'lobsterai-server', model: 'deepseek-small-20k',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, { model: call.model, text: truncate ? 'Unfinished summary' : 'Saved history',
            finishReason: truncate ? 'length' : 'stop', promptTokens: 2_000 });
        } else if (++mainCalls === 1) {
          sendSse(res, { model: call.model, text: 'Historical reply '.repeat(450), promptTokens: 18_500 });
        } else if (truncate) {
          sendContextLengthHttp400(res);
        } else {
          sendSse(res, { model: call.model, text: 'continued', promptTokens: 2_000 });
        }
      },
    });
    expect((await runPromptTurn(manager!, sid, 'Start a long session', 'req-len-1')).turnEndReason?.kind).toBe('completed');
    const failed = await runPromptTurn(manager!, sid, 'Continue history', 'req-len-2', 2);
    expect(failed.turnEndReason?.kind).toBe('error');
    expect(failed.compactionEvents.filter(e => e.type === 'compaction/end')).toHaveLength(1);
    const calls = callsByCoworkSession.get(cwId) ?? [];
    expect(calls.filter(c => c.isCompaction).map(c => c.maxTokens)).toEqual([2_048, 2_048]);

    truncate = false;
    const next = await runPromptTurn(manager!, sid, 'Continue again', 'req-len-3', 3);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(next.assistantTexts.join('')).toContain('continued');
    expect(next.compactionEvents.some(e => e.type === 'compaction/end' && !e.hasError)).toBe(true);
  }, 40_000);

  test('Scenario 4: switching to a 1M model and immediately running manual /compact routes summarization to the new 1M model', async () => {
    const cwId = 'cw-s4';
    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, {
            model: call.model,
            text: [
              '## Primary Request and Intent',
              '- Compact via 1M model.',
              '## Key Technical Concepts',
              '- (none)',
              '## Files and Code',
              '- (none)',
              '## Errors and Fixes',
              '- (none)',
              '## Pending Jobs',
              '- (none)',
              '## Current Work',
              '- (none)',
              '## Next Step',
              '- (none)',
              '## Critical Context',
              '- (none)',
            ].join('\n'),
            promptTokens: 5_000,
          });
          return;
        }
        sendSse(res, { model: call.model, text: `Detailed answer ${'d'.repeat(3_000)}`, promptTokens: 5_000 });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, `Long question 1 ${'q'.repeat(3_000)}`, 'req-s4-1');
    expect(t1.turnEndReason?.kind).toBe('completed');
    const t2 = await runPromptTurn(manager!, sid, `Long question 2 ${'w'.repeat(3_000)}`, 'req-s4-2', 2);
    expect(t2.turnEndReason?.kind).toBe('completed');

    // Switch to 1M model without sending a new turn yet, then immediately run manual /compact!
    const client = manager!.getClient();
    await client.selectModel({
      sessionId: sid,
      provider: 'lobsterai-server',
      model: 'deepseek-1m',
    });

    const compactRes = await client.executeCommand({ agentId: sid, line: '/compact' });
    expect(compactRes).toBeDefined();

    const compactionCalls = (callsByCoworkSession.get(cwId) ?? []).filter((c) => c.isCompaction);
    expect(compactionCalls.length).toBeGreaterThanOrEqual(1);
    expect(compactionCalls[0].model).toBe('deepseek-1m');
    expect(compactionCalls[0].lobsteraiOptions?.thinking?.level).toBe('off');
  }, 40_000);

  test('Scenario 5: default 400K on 1M-authorized model preserves completed 406K stop answer and compacts before next step', async () => {
    const cwId = 'cw-s5';
    let mainTurn = 0;

    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, {
            model: call.model,
            text: [
              '## Primary Request and Intent',
              '- Preserved 406K answer then compacted.',
              '## Key Technical Concepts',
              '- (none)',
              '## Files and Code',
              '- (none)',
              '## Errors and Fixes',
              '- (none)',
              '## Pending Jobs',
              '- (none)',
              '## Current Work',
              '- (none)',
              '## Next Step',
              '- (none)',
              '## Critical Context',
              '- (none)',
            ].join('\n'),
            promptTokens: 20_000,
          });
          return;
        }
        mainTurn += 1;
        if (mainTurn === 1) {
          sendSse(res, {
            model: call.model,
            text: `Completed 406K answer ${'k'.repeat(3_000)}`,
            promptTokens: 406_000,
          });
          return;
        }
        sendSse(res, {
          model: call.model,
          text: 'Turn 2 succeeded cleanly after proactive compaction.',
          promptTokens: 25_000,
        });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, `First turn ${'p'.repeat(3_000)}`, 'req-s5-1');
    expect(t1.turnEndReason?.kind).toBe('completed');
    expect(t1.assistantTexts.join('')).toContain('Completed 406K answer');
    expect(t1.compactionEvents).toHaveLength(0);

    // Turn 2 should trigger pre-step proactive compaction because 406K >= 400K * 0.8 (320K).
    const t2 = await runPromptTurn(manager!, sid, 'Follow-up after slight overshoot', 'req-s5-2', 2);
    expect(t2.turnEndReason?.kind).toBe('completed');
    expect(t2.assistantTexts.join('')).toContain('Turn 2 succeeded cleanly after proactive compaction.');
    expect(t2.compactionEvents.some((e) => e.type === 'compaction/end' && !e.hasError)).toBe(true);
  }, 40_000);

  test('Scenario 6: unknown 3rd-party 200K proxy does NOT accept 210K silent-overflow stop response', async () => {
    const cwId = 'cw-s6';
    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'custom-proxy',
      model: 'proxy-200k',
      responder: (call, res) => {
        sendSse(res, {
          model: call.model,
          text: 'Silently truncated proxy answer',
          promptTokens: 210_000,
        });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, 'Test strict proxy overflow', 'req-s6-1');
    expect(t1.turnEndReason?.kind).toBe('error');
    const errObj = t1.turnEndReason?.error as { code?: string; message?: string } | undefined;
    expect(errObj?.code).toBe(ContextOverflowFailureCode.ContextWindowExceeded);
  }, 30_000);

  test('Scenario 7: explicit smaller session override (400K -> 64K) triggers pre-step compaction at 64K threshold', async () => {
    const cwId = 'cw-s7';
    let mainTurn = 0;

    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      contextWindowOverride: 64_000,
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, {
            model: call.model,
            text: [
              '## Primary Request and Intent',
              '- Compacted at 64K override.',
              '## Key Technical Concepts',
              '- (none)',
              '## Files and Code',
              '- (none)',
              '## Errors and Fixes',
              '- (none)',
              '## Pending Jobs',
              '- (none)',
              '## Current Work',
              '- (none)',
              '## Next Step',
              '- (none)',
              '## Critical Context',
              '- (none)',
            ].join('\n'),
            promptTokens: 8_000,
          });
          return;
        }
        mainTurn += 1;
        if (mainTurn === 1) {
          // 56K >= 64K * 0.8 (51.2K), but far below 400K * 0.8 (320K).
          sendSse(res, {
            model: call.model,
            text: `Turn 1 answer ${'s'.repeat(3_000)}`,
            promptTokens: 56_000,
          });
          return;
        }
        sendSse(res, { model: call.model, text: 'Turn 2 compacted at 64K.', promptTokens: 10_000 });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, `First turn ${'u'.repeat(3_000)}`, 'req-s7-1');
    expect(t1.turnEndReason?.kind).toBe('completed');
    const t2 = await runPromptTurn(manager!, sid, 'Second turn should compact at 64K', 'req-s7-2', 2);
    expect(t2.turnEndReason?.kind).toBe('completed');
    expect(t2.compactionEvents.some((e) => e.type === 'compaction/end' && !e.hasError)).toBe(true);
  }, 40_000);

  test('Scenario 8: custom models across 8K-128K (including small and high-maxTokens configs) trigger pre-step compaction near ~75-80% without premature compaction', async () => {
    const compactSummary = [
      '## Primary Request and Intent',
      '- Compacted custom model turn.',
      '## Key Technical Concepts',
      '- (none)',
      '## Files and Code',
      '- (none)',
      '## Errors and Fixes',
      '- (none)',
      '## Pending Jobs',
      '- (none)',
      '## Current Work',
      '- (none)',
      '## Next Step',
      '- (none)',
      '## Critical Context',
      '- (none)',
    ].join('\n');

    const cases = [
      { id: 's8-128k-8k', model: 'custom-128k-8k', window: 128_000, belowTokens: 90_000, triggerTokens: 105_000 },
      { id: 's8-128k-64k', model: 'custom-128k-64k', window: 128_000, belowTokens: 60_000, triggerTokens: 102_000 },
      { id: 's8-64k-64k', model: 'custom-64k-64k', window: 64_000, belowTokens: 40_000, triggerTokens: 52_000 },
      { id: 's8-32k-16k', model: 'custom-32k-16k', window: 32_000, belowTokens: 12_000, triggerTokens: 26_000 },
      { id: 's8-16k-8k', model: 'custom-16k-8k', window: 16_000, belowTokens: 8_000, triggerTokens: 13_500 },
      // Include the system prompt and tool schemas in mock usage so DSH can use the provider anchor.
      { id: 's8-8k-auto', model: 'custom-8k-auto', window: 8_192, belowTokens: 6_100, triggerTokens: 6_800 },
    ];

    for (const c of cases) {
      const smallWindow = c.window === 8_192;
      let mainCount = 0;
      const sid = await createBoundSession({
        coworkSessionId: c.id,
        provider: 'custom-proxy',
        model: c.model,
        responder: (call, res) => {
          if (call.isCompaction) {
            sendSse(res, { model: call.model, text: compactSummary, promptTokens: 1_000 });
            return;
          }
          mainCount += 1;
          const pt = mainCount === 1 ? c.belowTokens : mainCount === 2 ? c.triggerTokens : 2_000;
          sendSse(res, { model: call.model, text: `Reply ${mainCount} ${smallWindow ? '' : 'r'.repeat(1_200)}`, promptTokens: pt });
        },
      });

      const t1 = await runPromptTurn(manager!, sid, smallWindow ? 'Turn 1' : `Turn 1 ${'a'.repeat(1_500)}`, `req-${c.id}-1`, 1);
      expect(t1.turnEndReason?.kind).toBe('completed');
      const proj = await manager!.getClient().getSessionProjections(sid);
      const cp = (proj?.values as Record<string, Record<string, unknown>> | undefined)?.contextPressure;
      expect(cp?.contextWindow).toBe(c.window);

      // Below threshold: must NOT prematurely compact.
      const t2 = await runPromptTurn(manager!, sid, `Turn 2 ${'b'.repeat(400)}`, `req-${c.id}-2`, 2);
      expect(t2.turnEndReason?.kind).toBe('completed');
      expect(t2.compactionEvents, c.model).toHaveLength(0);
      const calls = callsByCoworkSession.get(c.id)!;
      expect(calls.some(call => call.isCompaction), c.model).toBe(false);

      // Above ~75-80% threshold: MUST trigger pre-step compaction cleanly.
      const t3 = await runPromptTurn(manager!, sid, 'Turn 3 follow-up', `req-${c.id}-3`, 3);
      expect(t3.turnEndReason?.kind).toBe('completed');
      expect(t3.compactionEvents.some((e) => e.type === 'compaction/end' && !e.hasError), c.model).toBe(true);
      expect(calls.some(call => call.isCompaction), c.model).toBe(true);
    }
  }, 60_000);

  test('Scenario 9: both custom and plan models with Chinese text trust live provider usage and do NOT prematurely compact at ~52-55%', async () => {
    const cases = [
      { id: 's9-custom-zh', provider: 'custom-proxy', model: 'custom-100k-zh', chars: 85_000, usageTokens: 52_000 },
      { id: 's9-plan-zh', provider: 'lobsterai-server', model: 'deepseek-pro', chars: 175_000, usageTokens: 110_000 },
    ];

    for (const c of cases) {
      let mainCount = 0;
      const sid = await createBoundSession({
        coworkSessionId: c.id,
        provider: c.provider,
        model: c.model,
        responder: (call, res) => {
          mainCount += 1;
          sendSse(res, {
            model: call.model,
            text: '中文回复测试内容。'.repeat(200),
            promptTokens: c.usageTokens + mainCount * 500,
          });
        },
      });

      const chineseTurn = '中文长对话测试内容。'.repeat(Math.ceil(c.chars / 10));
      const t1 = await runPromptTurn(manager!, sid, chineseTurn, `req-${c.id}-1`, 1);
      expect(t1.turnEndReason?.kind).toBe('completed');

      const t2 = await runPromptTurn(manager!, sid, '请继续下一步', `req-${c.id}-2`, 2);
      expect(t2.turnEndReason?.kind).toBe('completed');
      expect(t2.compactionEvents).toHaveLength(0);
    }
  }, 40_000);

  test('Scenario 10: plan slider shrink (1M->400K) and live custom model window edit (200K->64K via syncProviders) take effect on the next turn', async () => {
    const compactSummary = [
      '## Primary Request and Intent',
      '- Compacted after dynamic window shrink.',
      '## Key Technical Concepts',
      '- (none)',
      '## Files and Code',
      '- (none)',
      '## Errors and Fixes',
      '- (none)',
      '## Pending Jobs',
      '- (none)',
      '## Current Work',
      '- (none)',
      '## Next Step',
      '- (none)',
      '## Critical Context',
      '- (none)',
    ].join('\n');

    // 10a: Plan slider 1M -> 400K.
    let planMainCount = 0;
    const planSid = await createBoundSession({
      coworkSessionId: 'cw-s10-plan',
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      contextWindowSelection: '1m',
      contextWindowOverride: 1_000_000,
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, { model: call.model, text: compactSummary, promptTokens: 5_000 });
          return;
        }
        planMainCount += 1;
        const pt = planMainCount === 1 ? 350_000 : planMainCount === 2 ? 360_000 : 12_000;
        sendSse(res, { model: call.model, text: `Plan reply ${planMainCount} ${'k'.repeat(2_000)}`, promptTokens: pt });
      },
    });
    const pt1 = await runPromptTurn(manager!, planSid, `Plan turn 1 ${'p'.repeat(2_000)}`, 'req-s10p-1', 1);
    expect(pt1.turnEndReason?.kind).toBe('completed');
    const pt2 = await runPromptTurn(manager!, planSid, 'Plan turn 2 under 1M', 'req-s10p-2', 2);
    expect(pt2.turnEndReason?.kind).toBe('completed');
    expect(pt2.compactionEvents).toHaveLength(0);

    await manager!.bindSessionContext({
      sessionId: planSid,
      coworkSessionId: 'cw-s10-plan',
      contextWindowSelection: '400k',
      contextWindowOverride: 400_000,
    });
    const pt3 = await runPromptTurn(manager!, planSid, 'Plan turn 3 after shrinking to 400K', 'req-s10p-3', 3);
    expect(pt3.turnEndReason?.kind).toBe('completed');
    expect(pt3.compactionEvents.some((e) => e.type === 'compaction/end' && !e.hasError)).toBe(true);
    const planProj = await manager!.getClient().getSessionProjections(planSid);
    expect((planProj?.values as Record<string, Record<string, unknown>>)?.contextPressure?.contextWindow).toBe(400_000);

    // 10b: Custom model edited from 200K -> 64K via syncProviders.
    let customMainCount = 0;
    const customSid = await createBoundSession({
      coworkSessionId: 'cw-s10-custom',
      provider: 'custom-proxy',
      model: 'custom-editable',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, { model: call.model, text: compactSummary, promptTokens: 3_000 });
          return;
        }
        customMainCount += 1;
        const pt = customMainCount === 1 ? 55_000 : 10_000;
        sendSse(res, { model: call.model, text: `Custom reply ${customMainCount} ${'m'.repeat(2_000)}`, promptTokens: pt });
      },
    });
    const ct1 = await runPromptTurn(manager!, customSid, `Custom turn 1 ${'n'.repeat(2_000)}`, 'req-s10c-1', 1);
    expect(ct1.turnEndReason?.kind).toBe('completed');

    await manager!.syncProviders(buildProvidersPayload(64_000));
    try {
      const ct2 = await runPromptTurn(manager!, customSid, 'Custom turn 2 after 200K->64K edit', 'req-s10c-2', 2);
      expect(ct2.turnEndReason?.kind).toBe('completed');
      expect(ct2.compactionEvents.some((e) => e.type === 'compaction/end' && !e.hasError)).toBe(true);
      const customProj = await manager!.getClient().getSessionProjections(customSid);
      expect((customProj?.values as Record<string, Record<string, unknown>>)?.contextPressure?.contextWindow).toBe(64_000);
    } finally {
      await manager!.syncProviders(buildProvidersPayload(200_000));
    }
  }, 45_000);

  test('Scenario 11: switching from 1M model to smaller 64K custom model preserves DSH MODEL_SWITCH_COMPACTION_FAILED on summarizer failure', async () => {
    const cwId = 'cw-s11';
    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-1m',
      responder: (call, res) => {
        if (call.isCompaction) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'summarizer unavailable' } }));
          return;
        }
        sendSse(res, { model: call.model, text: `1M reply ${'z'.repeat(2_500)}`, promptTokens: 120_000 });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, `First 1M turn ${'v'.repeat(2_500)}`, 'req-s11-1', 1);
    expect(t1.turnEndReason?.kind).toBe('completed');

    await manager!.getClient().selectModel({
      sessionId: sid,
      provider: 'custom-proxy',
      model: 'custom-64k-64k',
    });

    const t2 = await runPromptTurn(manager!, sid, 'Continue on smaller 64K model', 'req-s11-2', 2);
    expect(t2.turnEndReason?.kind).toBe('error');
    const errObj = t2.turnEndReason?.error as { code?: string; message?: string } | undefined;
    expect(errObj?.code).toBe('MODEL_SWITCH_COMPACTION_FAILED');

    // Only one model-switch compaction attempt on the previous 1M model (no pre-step double compaction).
    const compactionCalls = (callsByCoworkSession.get(cwId) ?? []).filter((c) => c.isCompaction);
    expect(compactionCalls).toHaveLength(1);
    expect(compactionCalls[0].model).toBe('deepseek-1m');
  }, 40_000);

  test.each([true, false])('Scenario 12: a long conversation switches to 64K when the previous 1M model is available=%s', async (previousAvailable) => {
    const cwId = `cw-s12-${previousAvailable}`;
    let mainTurn = 0;
    const compactSummary = [
      '## Primary Request and Intent',
      '- Compacted 1M history before switching to 64K.',
      '## Key Technical Concepts',
      '- (none)',
      '## Files and Code',
      '- (none)',
      '## Errors and Fixes',
      '- (none)',
      '## Pending Jobs',
      '- (none)',
      '## Current Work',
      '- (none)',
      '## Next Step',
      '- (none)',
      '## Critical Context',
      '- (none)',
    ].join('\n');

    const sid = await createBoundSession({
      coworkSessionId: cwId,
      provider: 'lobsterai-server',
      model: 'deepseek-1m',
      responder: (call, res) => {
        if (call.isCompaction) {
          sendSse(res, { model: call.model, text: compactSummary, promptTokens: 20_000 });
          return;
        }
        mainTurn += 1;
        const pts = [70_000, 150_000, 12_000];
        sendSse(res, {
          model: call.model,
          text: `Reply ${mainTurn} on ${call.model} ${'w'.repeat(400)}`,
          promptTokens: pts[mainTurn - 1] ?? 12_000,
        });
      },
    });

    const t1 = await runPromptTurn(manager!, sid, `First 1M turn ${'a'.repeat(1_000)}`, 'req-s12-1', 1);
    expect(t1.turnEndReason?.kind).toBe('completed');
    const t2 = await runPromptTurn(manager!, sid, `Second 1M turn ${'b'.repeat(1_000)}`, 'req-s12-2', 2);
    expect(t2.turnEndReason?.kind).toBe('completed');

    await manager!.getClient().selectModel({
      sessionId: sid,
      provider: 'custom-proxy',
      model: 'custom-64k-64k',
    });

    if (!previousAvailable) {
      const { providers } = buildProvidersPayload();
      onTestFinished(async () => { await manager!.syncProviders(buildProvidersPayload()); });
      await manager!.syncProviders({ providers: providers.map(provider => ({
        ...provider, models: provider.models.filter(model => model.id !== 'deepseek-1m'),
      })) });
    }
    const t3 = await runPromptTurn(manager!, sid, 'Continue on 64K model', 'req-s12-3', 3);
    expect(t3.turnEndReason?.kind).toBe('completed');
    expect(t3.assistantTexts.join('')).toContain('custom-64k-64k');
    const allCalls = callsByCoworkSession.get(cwId) ?? [];
    const compCalls = allCalls.filter((c) => c.isCompaction);
    expect(compCalls.length).toBeGreaterThanOrEqual(1);
    expect(new Set(compCalls.map(call => call.model))).toEqual(new Set([previousAvailable ? 'deepseek-1m' : 'custom-64k-64k']));
    if (previousAvailable) expect(compCalls[0].lobsteraiOptions?.thinking?.level).toBe('off');
  }, 40_000);

  test('Scenario 13: distinguishes near-window zero-output overflow from recoverable partial output', async () => {
    const sidOverflow = await createBoundSession({
      coworkSessionId: 'cw-s13-zero',
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      responder: (call, res) => {
        sendSse(res, {
          model: call.model,
          text: '',
          promptTokens: 396_000,
          completionTokens: 0,
          finishReason: 'length',
        });
      },
    });
    const tOverflow = await runPromptTurn(manager!, sidOverflow, '简短问题', 'req-s13-1', 1);
    expect(tOverflow.turnEndReason?.kind).toBe('error');
    const errObj = tOverflow.turnEndReason?.error as { code?: string } | undefined;
    expect(errObj?.code).toBe(ContextOverflowFailureCode.ContextWindowExceeded);

    let partialSent = false;
    const sidPartial = await createBoundSession({
      coworkSessionId: 'cw-s13-partial',
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      responder: (call, res) => {
        if (partialSent) {
          sendSse(res, { model: call.model, text: 'Finished.', promptTokens: 500 });
          return;
        }
        partialSent = true;
        sendSse(res, {
          model: call.model,
          text: 'Partial output',
          promptTokens: 396_000,
          completionTokens: 10,
          finishReason: 'length',
        });
      },
    });
    const tPartial = await runPromptTurn(manager!, sidPartial, '简短问题', 'req-s13-2', 1);
    expect(tPartial.turnEndReason?.kind).toBe('completed');
    expect(tPartial.assistantTexts.join('')).toContain('Partial output');
  }, 40_000);

  const customSession = 'cw-output-custom';
  async function syncOutputModels(model: string, maxTokens?: number, contextWindow = 400_000) {
    onTestFinished(async () => { await manager!.syncProviders(buildProvidersPayload()); });
    await manager!.syncProviders(buildDshProvidersPayload({
      modelAuthProxyUrl: origin,
      providers: {
        // Same ID on a direct API-key route. Only plan requests get a LobsterAI session header.
        'custom-proxy': {
          apiFormat: 'openai', baseUrl: `${origin}/v1`, apiKey: 'mock-proxy-key',
          headers: { 'x-test-session': customSession },
          models: [{ id: model, contextWindow: 400_000, maxTokens: 256_000 }],
        },
        [OpenClawProviderId.LobsteraiServer]: {
          authType: 'lobster_plan', apiFormat: 'openai',
          models: [{
            id: model, maxTokens, contextWindow, supportsThinking: true,
            contextWindows: [{ id: '1m', contextWindow: 1_000_000 }],
            requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
            thinkingConfig: {
              defaultLevel: ModelThinkingLevel.High,
              options: [
                { level: ModelThinkingLevel.Off, openclawLevel: OpenClawThinkingLevel.Off },
                { level: ModelThinkingLevel.High, openclawLevel: OpenClawThinkingLevel.High },
                { level: ModelThinkingLevel.Max, openclawLevel: OpenClawThinkingLevel.XHigh },
              ],
            },
          }],
        },
      },
    }));
  }

  test.each([
    [400_000, undefined, 32_768, 65_536],
    [400_000, 65_536, 65_536, 65_536],
    [400_000, 196_608, 196_608, 65_536],
    [400_000, 12_288, 12_288, 12_288],
    [65_536, 65_536, 32_768, 16_384],
  ] as const)('plan output and summary retry limits for window %i and server cap %s', async (
    window, cap, ordinary, summary,
  ) => {
    const model = 'kimi-1218-preview';
    await syncOutputModels(model, cap, window);
    const coworkSessionId = `cw-cap-${window}-${cap}`;
    let summaries = 0;
    const sid = await createBoundSession({
      coworkSessionId, provider: OpenClawProviderId.LobsteraiServer, model,
      responder: (call, res) => {
        const truncated = call.isCompaction && ++summaries === 1;
        sendSse(res, {
          model, promptTokens: 2_000, finishReason: truncated ? 'length' : 'stop',
          text: call.isCompaction ? 'Short checkpoint' : 'Previous answer '.repeat(200),
        });
      },
    });
    const turn = await runPromptTurn(manager!, sid, 'Summarize this task. '.repeat(200), coworkSessionId);
    expect(turn.turnEndReason?.kind).toBe('completed');
    await manager!.getClient().executeCommand({ agentId: sid, line: '/compact' });
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    expect(calls.map(call => [call.isCompaction, call.maxTokens])).toEqual([
      [false, ordinary], [true, summary], [true, summary],
    ]);
    expect(calls.every(call => call.maxTokensField === 'max_completion_tokens')).toBe(true);
  }, 40_000);

  test.each([
    ['deepseek-flash', ModelThinkingLevel.High, 'reasoning', undefined],
    ['deepseek-v4-pro', ModelThinkingLevel.Max, 'partial', undefined],
    ['deepseek-v4-flash', ModelThinkingLevel.Off, 'empty', undefined],
    ['deepseek-v4-flash-vision-exp', ModelThinkingLevel.High, 'tool', undefined],
    ['deepseek-flash', ModelThinkingLevel.High, 'partial', 16_384],
  ] as const)('plan %s keeps %s thinking, ends on one %s truncation and resumes only on user input (cap %s)', async (model, effort, variant, cap) => {
    await syncOutputModels(model, cap);
    const coworkSessionId = `cw-native-${model}-${variant}`;
    let requests = 0;
    const sid = await createBoundSession({
      coworkSessionId, provider: OpenClawProviderId.LobsteraiServer, model, reasoningEffort: effort,
      responder: (call, res) => {
        requests++;
        sendSse(res, requests === 1 ? {
          model, promptTokens: 500, finishReason: 'length',
          completionTokens: variant === 'empty' ? 0 : call.maxTokens,
          text: variant === 'partial' ? 'Partial answer' : '',
          reasoning: variant === 'reasoning' ? 'Thinking about the task' : undefined,
          toolCall: variant === 'tool' ? { id: 'cutoff', name: 'read_file', arguments: '{"path":' } : undefined,
        } : { model, text: 'Finished', promptTokens: 600 });
      },
    });
    const first = await runPromptTurn(manager!, sid, 'Complete the task', coworkSessionId);
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model, maxTokensField: 'max_tokens', maxTokens: cap ?? 256_000,
      lobsteraiOptions: { thinking: { level: effort } },
    });
    expect(first.turnEndReason).toEqual({ kind: 'max-tokens' });
    expect(first.toolCallCount).toBe(0);
    if (variant === 'partial') expect(first.assistantTexts).toContain('Partial answer');
    const next = await runPromptTurn(manager!, sid, '继续', coworkSessionId + '-manual', 2);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(calls).toHaveLength(2);
    const history = calls[1].messages;
    expect(extractMessageText(history.filter(m => m.role === 'user').at(-1)?.content)).toContain('继续');
    expect(JSON.stringify(history)).not.toContain('Your previous response reached its output limit');
    if (variant === 'partial') expect(JSON.stringify(history)).toContain('Partial answer');
    if (variant === 'tool') expect(JSON.stringify(history)).not.toContain('"id":"cutoff"');
  }, 40_000);

  test('a steer accepted before a plan cutoff can finish the turn without a stale limit notice', async () => {
    const model = 'deepseek-flash';
    const coworkSessionId = 'cw-native-steer';
    await syncOutputModels(model);
    const first = Promise.withResolvers<http.ServerResponse>();
    let requests = 0;
    const sid = await createBoundSession({
      coworkSessionId, provider: OpenClawProviderId.LobsteraiServer, model,
      responder: (_call, res) => {
        if (++requests === 1) first.resolve(res);
        else sendSse(res, { model, text: 'Short answer', promptTokens: 600 });
      },
    });
    const pending = runPromptTurn(manager!, sid, 'Write a report', coworkSessionId);
    const response = await Promise.race([
      first.promise,
      pending.then(() => { throw new Error('Initial request never reached the gateway'); }),
    ]);
    const steer = await manager!.getClient().promptSession({
      sessionId: sid, requestId: 'cw-native-steer-update', mode: 'steer',
      content: [{ type: 'text', text: 'Give a short answer instead' }],
    });
    sendSse(response, { model, text: '', reasoning: 'Thinking', promptTokens: 500, finishReason: 'length' });
    const turn = await pending;
    expect(steer.accepted).toBe(true);
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].messages)).toContain('Give a short answer instead');
    expect(JSON.stringify(calls[1].messages)).not.toContain('Your previous response reached its output limit');
    expect(turn.assistantTexts).toContain('Short answer');
    expect(turn.turnEndReason?.kind).toBe('completed');
  }, 40_000);

  test('a long 400K plan request fits its output to available context without shrinking a simultaneous 1M call', async () => {
    const model = 'deepseek-flash';
    await syncOutputModels(model);
    const prompt = Array.from({ length: 24_000 }, (_, i) => `编号 ${String(i).padStart(6, '0')} 状态为正常。`).join('\n');
    const run = async (selection: string) => {
      const coworkSessionId = 'cw-plan-window-' + selection;
      const sid = await createBoundSession({
        coworkSessionId, provider: OpenClawProviderId.LobsteraiServer, model, contextWindowSelection: selection,
        responder: (call, res) => sendSse(res, { model: call.model, text: 'OK', promptTokens: 225_000 }),
      });
      const turn = await runPromptTurn(manager!, sid, prompt, coworkSessionId);
      expect(turn.turnEndReason?.kind).toBe('completed');
      expect(turn.compactionEvents).toHaveLength(0);
      const calls = callsByCoworkSession.get(coworkSessionId)!;
      expect(calls).toHaveLength(1);
      return calls[0].maxTokens;
    };
    const [small, large] = await Promise.all([run('400k'), run('1m')]);
    expect(small).toBeGreaterThan(32_768);
    expect(small).toBeLessThan(200_000);
    expect(large).toBe(256_000);
  }, 40_000);

  test('the same DeepSeek ID on a custom provider keeps its capped default and automatic continuation', async () => {
    const model = 'deepseek-flash';
    await syncOutputModels(model);
    let requests = 0;
    const sid = await createBoundSession({
      coworkSessionId: customSession, provider: 'custom-proxy', model,
      responder: (call, res) => sendSse(res, {
        model: call.model, promptTokens: 500, text: 'Answer', finishReason: ++requests === 1 ? 'length' : 'stop',
      }),
    });
    const result = await runPromptTurn(manager!, sid, 'Complete the task', customSession);
    expect(result.turnEndReason?.kind).toBe('completed');
    const calls = callsByCoworkSession.get(customSession)!;
    expect(calls.map(call => call.maxTokens)).toEqual([131_072, 131_072]);
    expect(calls.every(call => !call.lobsteraiOptions)).toBe(true);
    expect(JSON.stringify(calls[1].messages)).toContain('Your previous response reached its output limit');
  }, 40_000);

  test.each(['finish', 'cancel', 'no-progress'] as const)('continues a truncated response in the same turn: %s', async (outcome) => {
    const coworkSessionId = 'cw-output-continuation-' + outcome;
    const model = 'qwen4-max';
    await syncOutputModels(model);
    const streaming = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    let requests = 0;
    const sid = await createBoundSession({
      coworkSessionId, provider: 'lobsterai-server', model,
      responder: (call, res) => {
        requests++;
        if (requests === 2 && outcome === 'cancel') {
          res.once('close', closed.resolve);
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(': continuation started\n\n');
          streaming.resolve();
          return;
        }
        const truncated = requests === 1 || requests === 2;
        const reasoningOnly = truncated && (requests === 1 || outcome === 'no-progress');
        sendSse(res, {
          model: call.model, promptTokens: 500, finishReason: truncated ? 'length' : 'stop',
          text: reasoningOnly ? '' : truncated ? 'Partial answer' : 'Final sentence',
          reasoning: reasoningOnly ? 'Thinking about the task' : undefined,
        });
      },
    });
    const pending = runPromptTurn(manager!, sid, 'Complete the task', coworkSessionId);
    if (outcome === 'cancel') {
      await Promise.race([streaming.promise, pending.then(() => { throw new Error('Continuation never started'); })]);
      expect((await manager!.getClient().cancelSession(sid)).accepted).toBe(true);
      expect((await pending).turnEndReason?.kind).toBe('aborted');
      await closed.promise;
    } else {
      const result = await pending;
      expect(result.turnEndReason).toMatchObject(outcome === 'finish'
        ? { kind: 'completed' }
        : { kind: 'error', error: { code: 'LOBSTER_OUTPUT_NO_PROGRESS' } });
      if (outcome === 'finish') {
        expect(result.assistantTexts.join(' ')).toContain('Final sentence');
        const thirdCall = callsByCoworkSession.get(coworkSessionId)![2];
        expect(thirdCall.messages.some(m => m.role === 'assistant' && extractMessageText(m.content).includes('Partial answer'))).toBe(true);
      }
    }
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    expect(calls).toHaveLength(outcome === 'finish' ? 3 : 2);
    expect(calls.every(call => call.model === model)).toBe(true);
    expect(calls.every(call => call.maxTokens === 32_768)).toBe(true);

    const previousRequests = calls.length;
    const nextPrompt = 'Answer this new question.';
    const next = await runPromptTurn(manager!, sid, nextPrompt, coworkSessionId + '-next', 2);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(calls).toHaveLength(previousRequests + 1);
    const lastInput = calls.at(-1)!.messages.filter(message => message.role === 'user').at(-1);
    expect(extractMessageText(lastInput?.content)).toContain(nextPrompt);
  }, 40_000);

  test.each([
    ['invalid_api_key', 'authentication_error', 'AUTH'],
    ['content_filter', 'invalid_request_error', 'CONTENT_REFUSED'],
    ['insufficient_quota', 'insufficient_quota', 'QUOTA'],
    ['incomplete_response', 'server_error', DshStreamDropFailureCode.StreamClosed],
  ] as const)('keeps HTTP 200 SSE error %s through the real SDK and retry policy', async (code, type, terminalCode) => {
    let attempts = 0;
    const sid = await createBoundSession({
      coworkSessionId: `cw-stream-${code}`, provider: OpenClawProviderId.LobsteraiServer, model: 'deepseek-flash',
      responder: (call, res) => {
        if (++attempts > 1) {
          sendSse(res, { model: call.model, text: 'Recovered.', promptTokens: 500 });
          return;
        }
        // Identical text forces the adapter to distinguish errors by code/type.
        const error = { code, type, message: 'The model failed to generate a complete response. Please retry.' };
        const choices = [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ model: call.model, choices })}\n\n`);
        res.end(`data: ${JSON.stringify({ error })}\n\ndata: [DONE]\n\n`);
      },
    });
    const result = await runPromptTurn(manager!, sid, 'Check stream failure', `stream-${code}`);
    expect(attempts).toBe(1);
    expect(result.turnEndReason).toMatchObject({ kind: 'error', error: { code: terminalCode } });
    expect(result.assistantTexts).toEqual([]);
  }, 30_000);

  test('malformed tool arguments respect the default DSH retry limit without executing or blocking the next turn', async () => {
    const maxRetries = 5;
    const coworkSessionId = 'cw-invalid-tool-arguments';
    let attempts = 0;
    let failuresRemaining = 1;
    const sid = await createBoundSession({
      coworkSessionId, provider: 'lobsterai-server', model: 'deepseek-flash',
      responder: (call, res) => {
        attempts++;
        if (failuresRemaining > 0) {
          failuresRemaining--;
          sendSse(res, {
            model: call.model, text: '', promptTokens: 500, finishReason: 'tool_calls',
            toolCall: { id: `call_invalid_${attempts}`, name: 'read', arguments: '{"file_path":bad' },
          });
          return;
        }
        sendSse(res, { model: call.model, text: 'Recovered.', promptTokens: 500 });
      },
    });
    const first = await runPromptTurn(manager!, sid, 'Retry once', 'invalid-once');
    expect(first.turnEndReason?.kind).toBe('completed');
    expect(first.toolCallCount).toBe(0);
    expect(attempts).toBe(2);

    attempts = 0;
    failuresRemaining = maxRetries + 1;
    const exhausted = await runPromptTurn(manager!, sid, 'Stop at the limit', 'invalid-repeated', 2, 30_000);
    expect(exhausted.turnEndReason).toMatchObject({ kind: 'error', error: { code: 'INVALID_TOOL_ARGUMENTS' } });
    expect(exhausted.toolCallCount).toBe(0);
    expect(attempts).toBe(maxRetries + 1);

    attempts = 0;
    failuresRemaining = 0;
    const next = await runPromptTurn(manager!, sid, 'A fresh question', 'valid-next', 3);
    expect(next.turnEndReason?.kind).toBe('completed');
    expect(attempts).toBe(1);
  }, 40_000);

  test('a truncated tool call is never executed or replayed without a tool result', async () => {
    const coworkSessionId = 'cw-truncated-tool';
    const id = 'call_cutoff';
    let requests = 0;
    const sid = await createBoundSession({
      coworkSessionId, provider: 'lobsterai-server', model: 'deepseek-flash',
      responder: (call, res) => {
        requests++;
        sendSse(res, requests === 1 ? {
          model: call.model, text: '', promptTokens: 500, finishReason: 'length',
          toolCall: { id, name: 'read_file', arguments: '{"path":' },
        } : { model: call.model, text: 'Finished.', promptTokens: 500 });
      },
    });
    const result = await runPromptTurn(manager!, sid, 'Read the file', coworkSessionId);
    expect(result.turnEndReason?.kind).toBe('completed');
    expect(result.toolCallCount).toBe(0);
    const calls = callsByCoworkSession.get(coworkSessionId)!;
    expect(calls).toHaveLength(2);
    const history = calls[1].messages as Array<{
      role?: string; tool_calls?: Array<{ id: string }>; tool_call_id?: string;
    }>;
    const toolMessage = history.findIndex(msg => msg.tool_calls?.some(call => call.id === id));
    if (toolMessage >= 0) expect(history[toolMessage + 1]).toMatchObject({ role: 'tool', tool_call_id: id });
  }, 40_000);

  test('Scenario 14: numbered Chinese & Base64 SHA-256 manifests are blocked locally at 400K/1M with 0 HTTP and 0 wasted compactions, while fitting inputs pass', async () => {
    const makeNumbered = (lines: number) =>
      Array.from({ length: lines }, (_, i) => `编号 ${String(i + 1).padStart(6, '0')} 状态为正常。`).join('\n');
    const sha256Manifest = Array.from(
      { length: 14_800 },
      (_, i) => `sha256 ${createHash('sha256').update(`E2E-checksum-manifest-v1-${i}`).digest('base64')}`,
    ).join('\n');

    for (const model of ['deepseek-flash', 'qwen4-max']) {
      // 14a: Empty session rejects 47,400 numbered lines locally with 0 HTTP calls.
      const cwId = `cw-s14-block-${model}`;
      const sid = await createBoundSession({
        coworkSessionId: cwId,
        provider: 'lobsterai-server',
        model,
        responder: (call, res) => {
          sendSse(res, { model: call.model, text: 'should not be called', promptTokens: 450_000 });
        },
      });
      const turn = await runPromptTurn(manager!, sid, makeNumbered(47_400), `req-s14-${model}-block`, 1);
      expect(turn.turnEndReason?.kind).toBe('error');
      const errObj = turn.turnEndReason?.error as { code?: string; message?: string } | undefined;
      expect(errObj?.code).toBe(ContextOverflowFailureCode.ContextWindowExceeded);
      expect(classifyErrorKey(errObj?.message ?? '')).toBe(CoworkErrorI18nKey.InputTooLong);
      expect(callsByCoworkSession.get(cwId) ?? []).toHaveLength(0);

      // 14b: Empty session rejects 14,800-line Base64 SHA-256 manifest locally with 0 HTTP calls.
      const cwB64 = `cw-s14-b64-${model}`;
      const sidB64 = await createBoundSession({
        coworkSessionId: cwB64,
        provider: 'lobsterai-server',
        model,
        responder: (call, res) => {
          sendSse(res, { model: call.model, text: 'should not be called', promptTokens: 570_000 });
        },
      });
      const turnB64 = await runPromptTurn(manager!, sidB64, sha256Manifest, `req-s14-${model}-b64`, 1);
      expect(turnB64.turnEndReason?.kind).toBe('error');
      expect((turnB64.turnEndReason?.error as { code?: string } | undefined)?.code)
        .toBe(ContextOverflowFailureCode.ContextWindowExceeded);
      expect(callsByCoworkSession.get(cwB64) ?? []).toHaveLength(0);

      // 14c: Existing short history + oversized 47,400 lines rejects BEFORE compacting history (0 extra calls, 0 compactions).
      const cwHist = `cw-s14-hist-${model}`;
      const sidHist = await createBoundSession({
        coworkSessionId: cwHist,
        provider: 'lobsterai-server',
        model,
        responder: (call, res) => {
          sendSse(res, { model: call.model, text: 'HANDOFF_SHORT_OK', promptTokens: 12_000 });
        },
      });
      const tHist1 = await runPromptTurn(manager!, sidHist, '记住交接码 HANDOFF_SHORT_OK', `req-s14-${model}-hist1`, 1);
      expect(tHist1.turnEndReason?.kind).toBe('completed');
      expect(callsByCoworkSession.get(cwHist) ?? []).toHaveLength(1);
      const tHist2 = await runPromptTurn(manager!, sidHist, makeNumbered(47_400), `req-s14-${model}-hist2`, 2);
      expect(tHist2.turnEndReason?.kind).toBe('error');
      expect(tHist2.compactionEvents).toHaveLength(0);
      expect(callsByCoworkSession.get(cwHist) ?? []).toHaveLength(1);
    }

    // Qwen 1M accepts 47,400 numbered lines (~673K actual), while blocking 71,500 lines (with system+tools) and 76,000 lines locally with 0 HTTP.
    const qwen1mOkId = 'cw-s14-qwen1m-ok';
    const qwen1mOkSid = await createBoundSession({
      coworkSessionId: qwen1mOkId,
      provider: 'lobsterai-server',
      model: 'qwen4-max',
      contextWindowSelection: '1m',
      contextWindowOverride: 1_000_000,
      responder: (call, res) => {
        sendSse(res, { model: call.model, text: 'Qwen 1M handled 47.4K lines.', promptTokens: 673_000 });
      },
    });
    const tOk = await runPromptTurn(manager!, qwen1mOkSid, makeNumbered(47_400), 'req-s14-qwen1m-ok', 1);
    expect(tOk.turnEndReason?.kind).toBe('completed');
    expect(callsByCoworkSession.get(qwen1mOkId) ?? []).toHaveLength(1);

    const qwen1mBlockId = 'cw-s14-qwen1m-block';
    const qwen1mBlockSid = await createBoundSession({
      coworkSessionId: qwen1mBlockId,
      provider: 'lobsterai-server',
      model: 'qwen4-max',
      contextWindowSelection: '1m',
      contextWindowOverride: 1_000_000,
      responder: (call, res) => {
        sendSse(res, { model: call.model, text: 'should not be called', promptTokens: 1_070_000 });
      },
    });
    const tBlock = await runPromptTurn(manager!, qwen1mBlockSid, makeNumbered(76_000), 'req-s14-qwen1m-block', 1);
    expect(tBlock.turnEndReason?.kind).toBe('error');
    expect(callsByCoworkSession.get(qwen1mBlockId) ?? []).toHaveLength(0);
  }, 60_000);

  test('Scenario 15: after upstream rejects an oversized turn with CONTEXT_WINDOW_EXCEEDED, DshRuntimeAdapter rolls back the rejected input so follow-up "可以继续" costs 1 call and 0 compactions', async () => {
    type StoredSession = {
      id: string;
      cwd: string;
      status: string;
      title: string;
      agentId: string;
      claudeSessionId: string | null;
      executionMode: string;
      permissionPreset: DshPermissionPreset;
      dshAgentPreset: string;
      modelOverride: string | null;
      modelPresetId: string | null;
      thinkingLevel: string | null;
      contextWindowOverride: number | null;
      userQuestionsDisabled: boolean;
    };
    const sessions = new Map<string, StoredSession>();
    const messagesBySession = new Map<string, Array<{ id: string; type: string; content: string; metadata?: Record<string, unknown> }>>();
    let msgIdSeq = 0;

    const store = {
      runSessionTransaction: <T>(operation: () => T): T => operation(),
      getSession: (id: string) => sessions.get(id) ?? null,
      getLatestUserMessage: (id: string) => {
        const list = messagesBySession.get(id) ?? [];
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (list[i].type === 'user') return list[i];
        }
        return null;
      },
      addMessage: (id: string, msg: { type: string; content: string; metadata?: Record<string, unknown> }) => {
        msgIdSeq += 1;
        const saved = { id: `m-${msgIdSeq}`, ...msg, timestamp: Date.now() };
        const list = messagesBySession.get(id) ?? [];
        list.push(saved);
        messagesBySession.set(id, list);
        return saved;
      },
      updateMessageContent: (id: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
        const found = (messagesBySession.get(id) ?? []).find((m) => m.id === messageId);
        if (found) {
          found.content = content;
          if (metadata) found.metadata = { ...(found.metadata ?? {}), ...metadata };
        }
      },
      updateMessageMetadata: (id: string, messageId: string, metadata: Record<string, unknown>) => {
        const found = (messagesBySession.get(id) ?? []).find((m) => m.id === messageId);
        if (found) found.metadata = { ...(found.metadata ?? {}), ...metadata };
      },
      updateSession: (id: string, updates: Record<string, unknown>) => {
        const existing = sessions.get(id);
        if (existing) Object.assign(existing, updates);
      },
      getConfig: () => ({ workingDirectory: workspaceDir, executionMode: 'auto', memoryEnabled: false }),
    };

    const adapter = new DshRuntimeAdapter({
      hostManager: manager!,
      store: store as never,
      resolveModelSelection: async () => ({
        provider: 'lobsterai-server',
        model: 'qwen4-max',
        contextWindow: 1_000_000,
      }),
      syncProvidersBeforeTurn: async () => {},
    });

    const waitTurn = (
      cwId: string,
      promptText: string,
      isStart: boolean,
    ) => new Promise<{ ok: boolean; errors: string[] }>((resolve, reject) => {
      const errors: string[] = [];
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Adapter turn timed out for ${cwId}`));
      }, 20_000);
      const onError = (sid: string, err: string) => {
        if (sid === cwId) errors.push(err);
      };
      const onComplete = (sid: string) => {
        if (sid !== cwId) return;
        cleanup();
        resolve({ ok: true, errors });
      };
      const cleanup = () => {
        clearTimeout(timer);
        adapter.off('error', onError);
        adapter.off('complete', onComplete);
      };
      adapter.on('error', onError);
      adapter.on('complete', onComplete);
      const run = isStart
        ? adapter.startSession(cwId, promptText, { workspaceRoot: workspaceDir })
        : adapter.continueSession(cwId, promptText, { workspaceRoot: workspaceDir });
      run.then(() => {
        if (errors.length > 0) {
          cleanup();
          resolve({ ok: false, errors });
        }
      }).catch((err) => {
        cleanup();
        reject(err);
      });
    });

    // 15a: Turn 1 rejected upstream (like Qwen 1M DashScope "Range of input length should be [1, 983616]").
    // Turn 2 ("可以继续") MUST NOT replay Turn 1's rejected text or trigger compaction!
    const cw15a = 'cw-s15a-turn1-reject';
    sessions.set(cw15a, {
      id: cw15a,
      cwd: workspaceDir,
      status: 'idle',
      title: cw15a,
      agentId: 'main',
      claudeSessionId: null,
      executionMode: 'auto',
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
      dshAgentPreset: 'lobsterai',
      modelOverride: 'lobsterai-server/qwen4-max',
      modelPresetId: null,
      thinkingLevel: null,
      contextWindowOverride: 1_000_000,
      userQuestionsDisabled: true,
    });
    messagesBySession.set(cw15a, []);
    callsByCoworkSession.set(cw15a, []);
    respondersByCoworkSession.set(cw15a, (call, res) => {
      const joined = call.messages.map((m) => extractMessageText(m.content)).join('\n');
      if (joined.includes('REJECTED_OVERSIZED_PAYLOAD_TOKEN_983616')) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          error: { message: 'Range of input length should be [1, 983616]', type: 'invalid_request_error' },
        }));
        return;
      }
      sendSse(res, { model: call.model, text: '可以继续', promptTokens: 8_900 });
    });

    const t15a1 = await waitTurn(cw15a, 'REJECTED_OVERSIZED_PAYLOAD_TOKEN_983616', true);
    expect(t15a1.ok).toBe(false);
    expect(callsByCoworkSession.get(cw15a) ?? []).toHaveLength(1);

    const t15a2 = await waitTurn(cw15a, '请只回复“可以继续”四个字，不使用工具。', false);
    expect(t15a2).toEqual({ ok: true, errors: [] });
    const calls15a = callsByCoworkSession.get(cw15a) ?? [];
    expect(calls15a).toHaveLength(2);
    expect(calls15a.filter((c) => c.isCompaction)).toHaveLength(0);
    const turn2Payload = calls15a[1].messages.map((m) => extractMessageText(m.content)).join('\n');
    expect(turn2Payload).not.toContain('REJECTED_OVERSIZED_PAYLOAD_TOKEN_983616');
    expect(turn2Payload).toContain('可以继续');
    // Original failed user message stays visible in Cowork chat log.
    expect((messagesBySession.get(cw15a) ?? []).some((m) => m.type === 'user' && m.content.includes('REJECTED_OVERSIZED_PAYLOAD_TOKEN_983616'))).toBe(true);

    // 15b: Turn 1 succeeds with valid history -> Turn 2 rejected upstream -> Turn 3 keeps Turn 1 and drops Turn 2!
    const cw15b = 'cw-s15b-turn2-reject';
    sessions.set(cw15b, {
      id: cw15b,
      cwd: workspaceDir,
      status: 'idle',
      title: cw15b,
      agentId: 'main',
      claudeSessionId: null,
      executionMode: 'auto',
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
      dshAgentPreset: 'lobsterai',
      modelOverride: 'lobsterai-server/qwen4-max',
      modelPresetId: null,
      thinkingLevel: null,
      contextWindowOverride: 1_000_000,
      userQuestionsDisabled: true,
    });
    messagesBySession.set(cw15b, []);
    callsByCoworkSession.set(cw15b, []);
    respondersByCoworkSession.set(cw15b, (call, res) => {
      const joined = call.messages.map((m) => extractMessageText(m.content)).join('\n');
      if (joined.includes('TURN2_REJECTED_PAYLOAD_MARKER')) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          error: { message: 'Range of input length should be [1, 983616]', type: 'invalid_request_error' },
        }));
        return;
      }
      sendSse(res, { model: call.model, text: 'OK_VALID_REPLY', promptTokens: 10_000 });
    });

    const t15b1 = await waitTurn(
      cw15b,
      `KEEP_TURN1_CODE_ABC123\n${Array.from({ length: 220 }, (_, i) => `编号 ${String(i + 1).padStart(6, '0')} 状态为正常。`).join('\n')}`,
      true,
    );
    expect(t15b1.ok).toBe(true);
    const t15b2 = await waitTurn(
      cw15b,
      `TURN2_REJECTED_PAYLOAD_MARKER\n${Array.from({ length: 70_500 }, (_, i) => `编号 ${String(i + 1).padStart(6, '0')} 状态为正常。`).join('\n')}`,
      false,
    );
    expect(t15b2.ok).toBe(false);
    // Universal compaction-value gate MUST skip futile compaction of the short 220-line Turn 1
    // during Turn 2 (both pre-step AND after upstream [1, 983616] rejection -> 0 compaction calls total!).
    expect((callsByCoworkSession.get(cw15b) ?? []).filter((c) => c.isCompaction)).toHaveLength(0);
    const callsBeforeT15b3 = (callsByCoworkSession.get(cw15b) ?? []).length;
    const t15b3 = await waitTurn(cw15b, '请只回复“可以继续”', false);
    expect(t15b3).toEqual({ ok: true, errors: [] });

    const callsDuringT15b3 = (callsByCoworkSession.get(cw15b) ?? []).slice(callsBeforeT15b3);
    expect(callsDuringT15b3).toHaveLength(1);
    expect(callsDuringT15b3.filter((c) => c.isCompaction)).toHaveLength(0);
    const turn3Payload = callsDuringT15b3[0].messages.map((m) => extractMessageText(m.content)).join('\n');
    expect(turn3Payload).toContain('KEEP_TURN1_CODE_ABC123');
    expect(turn3Payload).not.toContain('TURN2_REJECTED_PAYLOAD_MARKER');

    // 15c: Turn 2 rejected in agent/pre-step (400K, 14,800-line Base64 SHA-256) MUST NOT fork the DSH session
    //      (inbox.claim already removed it and user/message was never written), and Turn 3 continues cleanly on
    //      the exact same DSH session with 1 HTTP call and 0 compactions!
    const cw15c = 'cw-s15c-prestep-no-fork';
    sessions.set(cw15c, {
      id: cw15c,
      cwd: workspaceDir,
      status: 'idle',
      title: cw15c,
      agentId: 'main',
      claudeSessionId: null,
      executionMode: 'auto',
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
      dshAgentPreset: 'lobsterai',
      modelOverride: 'lobsterai-server/qwen4-max',
      modelPresetId: null,
      thinkingLevel: null,
      contextWindowOverride: 400_000,
      userQuestionsDisabled: true,
    });
    messagesBySession.set(cw15c, []);
    callsByCoworkSession.set(cw15c, []);
    respondersByCoworkSession.set(cw15c, (call, res) => {
      sendSse(res, { model: call.model, text: 'OK_PRESTEP_FOLLOWUP', promptTokens: 12_000 });
    });

    const t15c1 = await waitTurn(cw15c, 'KEEP_PRESTEP_CODE_7788', true);
    expect(t15c1.ok).toBe(true);
    const dshSessionBeforePrestepReject = sessions.get(cw15c)?.claudeSessionId;
    expect(dshSessionBeforePrestepReject).toBeTruthy();

    const oversizedManifest15c = Array.from(
      { length: 14_800 },
      (_, i) => `sha256 ${createHash('sha256').update(`s15c-manifest-${i}`).digest('base64')}`,
    ).join('\n');
    const t15c2 = await waitTurn(cw15c, `PRESTEP_REJECT_MARKER\n${oversizedManifest15c}`, false);
    expect(t15c2.ok).toBe(false);
    // Zero forks on pre-step rejection -> same underlying DSH session ID!
    expect(sessions.get(cw15c)?.claudeSessionId).toBe(dshSessionBeforePrestepReject);
    expect(callsByCoworkSession.get(cw15c) ?? []).toHaveLength(1);

    const t15c3 = await waitTurn(cw15c, '请只回复“可以继续”', false);
    expect(t15c3).toEqual({ ok: true, errors: [] });
    const calls15c = callsByCoworkSession.get(cw15c) ?? [];
    expect(calls15c).toHaveLength(2);
    expect(calls15c.filter((c) => c.isCompaction)).toHaveLength(0);
    const turn3Payload15c = calls15c[1].messages.map((m) => extractMessageText(m.content)).join('\n');
    expect(turn3Payload15c).toContain('KEEP_PRESTEP_CODE_7788');
    expect(turn3Payload15c).not.toContain('PRESTEP_REJECT_MARKER');
  }, 60_000);
});
