import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

const plugin = (name: string) =>
  import(pathToFileURL(resolve('dsh-bundles/lobsterai-host/plugins', name + '.mjs')).href);
const Tool = { Read: 'read', Write: 'write', Review: 'exit_plan_mode', Ask: 'ask_user_question' } as const;
type Session = { id: string; header?: { origin: string; parentSession: string } };
type Exec = { name: string; agent: { session: Session }; arguments: Record<string, string> };
type Guard = (exec: Exec) => string | undefined;
type Preflight = (exec: Exec, next: () => void) => { kind: string; reason: string } | undefined;

async function setup() {
  const parent = { session: { id: 'root' } };
  const mode = { active: true, pending: false };
  const guards: Guard[] = [];
  const agents = { get: (id: string) => id === parent.session.id ? parent : undefined };
  const sessionProjections = {
    getProjections(session: Session, keys: Set<string>) {
      expect(keys.has('plan')).toBe(true);
      return { values: { plan: session === parent.session ? mode : { active: false } } };
    },
  };
  let preflight!: Preflight;
  const ctx = {
    get: (key: string) => ({ agents, sessionProjections })[key],
    tools: { guard: (fn: Guard) => guards.push(fn) },
    on: (name: string, hook: Preflight, options?: { prepend?: boolean }) => {
      if (name === 'tools/pre-execute' && options?.prepend) preflight = hook;
    },
    effect: vi.fn(),
  };
  (await plugin('approval-guard')).apply(ctx);
  const call = (name: string): Exec => ({ name, agent: parent, arguments: {} });
  return { ctx, mode, call, preflight, guard: (exec: Exec) => guards.map(fn => fn(exec)).find(Boolean) };
}

describe('plan mode at the actual tool boundary', () => {
  test('blocks mutations before approval and rechecks each call until the next committed step', async () => {
    const { mode, call, preflight, guard } = await setup();
    const cwd = mkdtempSync(join(tmpdir(), 'lobster-plan-guard-'));
    const perform = vi.fn(() => writeFileSync(join(cwd, 'out.txt'), 'approved'));
    try {
      const write = call(Tool.Write);
      expect(preflight(write, perform)).toMatchObject({ kind: 'deny', reason: expect.stringContaining(Tool.Review) });
      mode.pending = true;
      if (!guard(write)) perform();
      expect(perform).not.toHaveBeenCalled();
      expect(readdirSync(cwd)).toEqual([]);
      mode.active = false;
      mode.pending = false;
      preflight(write, () => { if (!guard(write)) perform(); });
      expect(readdirSync(cwd)).toEqual(['out.txt']);
      expect(perform).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('retains inspection and review while blocking other execution paths and existing children', async () => {
    const { call, preflight, guard } = await setup();
    for (const name of [Tool.Read, 'read_image', 'glob', 'grep', Tool.Ask, Tool.Review, 'get_goal']) {
      const next = vi.fn();
      preflight(call(name), next);
      expect(next).toHaveBeenCalledOnce();
      expect(guard(call(name))).toBeUndefined();
    }
    for (const name of ['edit', 'bash', 'pwsh', 'subagent', 'todo_write', 'update_goal', 'mcp_unknown']) {
      expect(guard(call(name))).toContain(Tool.Review);
    }
    const child = call(Tool.Write);
    child.agent = { session: { id: 'child', header: { origin: 'subagent', parentSession: 'root' } } };
    expect(guard(child)).toContain(Tool.Review);
    const independent = call(Tool.Write);
    independent.agent = { session: { id: 'other' } };
    expect(guard(independent)).toBeUndefined();
  });
});

const Kind = { Start: 'block-start', End: 'block-end', Text: 'text', Call: 'tool-call', Finish: 'finish' } as const;
const body = (text: string) => [
  { type: Kind.Start, index: 1, blockType: Kind.Text },
  { type: 'text-delta', index: 1, text },
  { type: Kind.End, index: 1, block: { type: Kind.Text, text } },
];
const finish = { type: Kind.Finish, reason: { kind: 'stop' }, replayState: 'original' };
const convert = async (chunks: unknown[], signal?: AbortSignal, messages?: unknown[]) =>
  Array.fromAsync((await plugin('plan-review-stream')).reviewPlanStream(chunks, signal, messages));

describe('native plan review fallback', () => {
  test('requires a live, local, interactive plan with the native tool available', async () => {
    const { ctx, mode } = await setup();
    const { shouldReviewPlan } = await plugin('plan-review-stream');
    const options = { sessionId: 'root', tools: [{ name: Tool.Review }] };
    expect(shouldReviewPlan(ctx, {}, options)).toBe(true);
    for (const binding of [undefined, { userQuestionsDisabled: true }, { remoteAllowedAgentIds: [] }, { remoteRequestId: 'phone' }]) {
      expect(shouldReviewPlan(ctx, binding, options)).toBe(false);
    }
    expect(shouldReviewPlan(ctx, {}, { ...options, tools: [] })).toBe(false);
    mode.active = false;
    expect(shouldReviewPlan(ctx, {}, options)).toBe(false);
  });

  test('submits one question for repeated prose, preserving usage without reusing stale replay state', async () => {
    const sentence = '计划：创建并检查结果文件。';
    const usage = { type: 'usage', usage: { totalTokens: 100 } };
    const reasoning = { type: Kind.End, index: 0, block: { type: 'reasoning', text: 'thinking' } };
    const chunks = await convert([reasoning, ...body(sentence + '\n' + sentence), usage, finish]);
    expect(chunks).toEqual([reasoning, usage,
      { type: Kind.Start, index: 1, blockType: Kind.Call },
      expect.objectContaining({ name: Tool.Review, argumentsDelta: JSON.stringify({ plan: '# ' + sentence }) }),
      { type: Kind.End, index: 1, block: { type: Kind.Call, id: expect.any(String), name: Tool.Review,
        arguments: JSON.stringify({ plan: '# ' + sentence }) } },
      { type: Kind.Finish, reason: { kind: 'tool-calls' } },
    ]);
  });

  test('retains pi-ai reasoning replay for feedback while replacing only text signatures', async () => {
    const response = { kind: 'pi-ai', version: 2, provider: 'lobsterai-server', model: 'deepseek-flash', stopReason: 'stop' };
    const thinking = { type: 'reasoning', thinkingSignature: 'fixture' };
    const replayState = { response, blocks: [thinking, { type: Kind.Text, textSignature: 'stale' }] };
    const chunks = await convert([
      { type: Kind.End, index: 0, block: { type: 'reasoning', text: 'fixture' } },
      ...body('计划：写入并回读结果。'), { ...finish, replayState },
    ]);
    expect(chunks.at(-1)).toEqual({
      type: Kind.Finish, reason: { kind: 'tool-calls' },
      replayState: { response: { ...response, stopReason: 'toolUse' }, blocks: [thinking, { type: Kind.Call }] },
    });
    expect(replayState.blocks[1]).toHaveProperty('textSignature');
  });

  test('a status about missing approval can only re-present the immediately dismissed review', async () => {
    const plan = '# 核验\n写入并回读结果。';
    const prior = { role: 'assistant', content: [{ type: Kind.Call, name: Tool.Review, id: 'a', arguments: JSON.stringify({ plan }) }] };
    const dismissal = { role: 'tool', toolCallId: 'a', isError: false, content: [{ text: 'The user dismissed the plan review to reply in their own words; plan mode remains active.' }] };
    const input = { role: 'user', source: { kind: 'user' } };
    const explanation = [...body('当前仍处于计划模式。你在对话里批准后，我仍无法结束计划模式。\n- 切换模式\n- 再次提交审批卡'), finish];
    const resubmission = await convert(explanation, undefined, [prior, dismissal, input]);
    expect(resubmission).toContainEqual(expect.objectContaining({ name: Tool.Review, argumentsDelta: JSON.stringify({ plan }) }));
    for (const history of [[], [prior, dismissal, input, input], [prior, { ...dismissal, isError: true }, input],
      [prior, dismissal, { source: { kind: 'plan-mode' } }, input], [prior, { ...dismissal, toolCallId: 'b' }, input]]) {
      expect(await convert(explanation, undefined, history)).toEqual(explanation);
    }
  });

  test('preserves questions, native calls, incomplete streams, errors and cancellation', async () => {
    const text = body('# 计划\n写入文件。');
    for (const input of [
      [...body('当前处于计划模式'), finish],
      [...body('Plan mode is active.'), finish],
      [...body('计划应该使用哪个目录？'), finish],
      [...body('无法读取原始文件，无法制定计划。'), finish],
      [...text, { type: Kind.Start, index: 2, blockType: Kind.Call }, { type: Kind.End, index: 2, block: { type: Kind.Call, name: Tool.Review } }, finish],
      [...text, { type: Kind.End, index: 2, block: { type: Kind.Call, name: Tool.Ask } }, finish],
      [...text, { type: Kind.End, index: 2, block: { type: 'image' } }, finish],
      text, ...['error', 'max-tokens', 'aborted'].map(kind => [...text, { type: Kind.Finish, reason: { kind } }]),
    ]) expect(await convert(input)).toEqual(input);
    expect(await convert([...text, finish], AbortSignal.abort())).toEqual([...text, finish]);
  });
});
