const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { until } = require('./desktop.cjs');
const { button, session, currentTask, waitMounted } = require('./sessions.cjs');

const title = 'WB-20 主流程';
const nativePrompt = 'WB 插件直发';
const requestId = 'workbench-business-receipt';

async function submitNative(client, sessionId, text = nativePrompt) {
  return client.evaluate(async request => {
    const method = 'session/prompt';
    const response = await fetch('/api/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method, rpcId: crypto.randomUUID(), payload: { args: { request } } }),
    });
    return response.ok ? (await response.json()).result : { ok: false, status: response.status };
  }, { sessionId, requestId, content: [{ type: 'text', text }] });
}

async function verifyBusiness({ desktop, model, step, capture }) {
  const { page, input, send, rows, native } = desktop;
  const task = () => currentTask(desktop, title);
  const status = state => until(() => task()?.status === state, state);
  const count = text => rows("select count(*) n from cowork_messages where session_id=? and type='user' and content=?", task().id, text)[0].n;
  const callsFor = text => model.calls.filter(call => JSON.stringify(call.messages.at(-1)).includes(text));
  await step('A3 / A4 · 运行时再发一条、按顺序执行', async () => {
    await send(title);
    await status('completed');
    await waitMounted(desktop, title);
    const first = 'WB-排队一';
    const second = 'WB-排队二';
    const start = model.calls.length;
    model.reply(first, { delay: 2400, text: '队列前完成' });
    await send(first);
    await until(() => callsFor(first).length === 1, 'first request');
    await send(second);
    await page.getByRole('status', { name: /排队中: WB-排队二/ }).waitFor();
    assert.equal(model.calls.length - start, 1);
    await until(() => callsFor(second).length === 1, 'queued request');
    await status('completed');
    assert.equal(model.calls.length - start, 2);
    assert.equal(count(first), 1);
    assert.equal(count(second), 1);
    assert(JSON.stringify(model.calls.at(-1).messages).includes('队列前完成'));
  });

  await step('A3 · /btw 侧聊独立历史和主会话草稿', async () => {
    const start = model.calls.length;
    await send('/btw 核对旁路');
    const query = 'select parent_session_id,dsh_session_id,status from cowork_side_chats where parent_session_id=?';
    await until(() => rows(query, task().id)[0]?.status === 'idle' &&
      rows("select count(*) n from cowork_side_chat_messages where type='assistant'")[0].n > 0, 'side chat');
    const [side] = rows(query, task().id);
    assert.notEqual('dsh:' + side.dsh_session_id, task().claude_session_id);
    const messages = rows('select type,content from cowork_side_chat_messages order by rowid');
    assert.equal(messages.at(-2).content, '核对旁路');
    assert.equal(messages.at(-1).type, 'assistant');
    assert.equal(count('核对旁路'), 0);
    assert.equal(model.calls.length - start, 1);
    const ui = require('./artifact-ui.cjs');
    const chat = await ui.surface(page, '[data-artifact-surface="lobster-sidechat"]');
    await chat.getByText('核对旁路', { exact: true }).first().waitFor();
    await capture(chat, 'btw');
    await ui.closeTab(ui.title(native(), /侧边聊天|Side chat/i).first());
    await waitMounted(desktop, title);
  });

  await step('A4 · 真实 DSH 子任务、父任务收尾和调用次数', async () => {
    const start = model.calls.length;
    const marker = randomUUID();
    model.reply('WB-子任务', { tool: 'subagent', args: { description: '隔离摘要', prompt: marker } });
    await send('WB-子任务');
    await until(() => model.calls.length >= start + 4, 'subagent return');
    await status('completed');
    await native().getByText('子智能体已完成任务').first().waitFor();
    const calls = model.calls.slice(start);
    assert.equal(calls.length, 4);
    assert.equal(new Set(calls.map(c => c.model)).size, 1);
    assert(calls.some(c => JSON.stringify(c.messages).includes(marker)));
    assert.equal(rows("select count(*) n from cowork_sessions where title like 'WB-20%'")[0].n, 1);
    return { calls: calls.length, model: calls[0].model };
  });

  await step('A4 · 模型拒绝请求、显式重试、停止执行', async () => {
    const text = 'WB-失败用例';
    model.reply(text, { error: 400 });
    await send(text);
    await status('error');
    assert.equal(callsFor(text).length, 1);
    await native().getByText(/Workbench test provider unavailable/).first().waitFor();
    await send(text);
    await until(() => callsFor(text).length === 2, 'second explicit submission');
    await status('completed');
    assert.equal(count(text), 2);
    const long = 'WB-用户停止';
    model.reply(long, { delay: 7000 });
    await send(long);
    await until(() => callsFor(long).length === 1, 'streaming request');
    await button(page, '停止').click();
    await until(() => task().status !== 'running', 'stop result');
    assert.equal(callsFor(long).length, 1);
    assert.equal(count(long), 1);
    return { attempts: callsFor(text).length, stopped: task().status };
  });

  await step('A4 / A8 · 同请求并发回执和冲突内容', async () => {
    await input().fill('保留原草稿');
    const client = await waitMounted(desktop, title);
    const id = task().claude_session_id.slice(4);
    const start = model.calls.length;
    const results = await Promise.all([submitNative(client, id), submitNative(client, id)]);
    for (const result of results) assert.equal(result.value?.accepted, true);
    await status('completed');
    assert.equal((await submitNative(client, id, 'WB 冲突内容')).ok, false);
    assert.equal(await input().inputValue(), '保留原草稿');
    assert.equal(model.calls.length, start + 1);
    assert.equal(count(nativePrompt), 1);
    assert.equal(count('WB 冲突内容'), 0);
  });

  await step('A3 · 原生会话分支和回到主任务', async () => {
    const source = task();
    const start = model.calls.length;
    await button(native(), '在新对话中分支').last().click();
    const fork = await until(() => rows('select * from cowork_sessions where parent_session_id=?', source.id)[0], 'fork');
    assert.notEqual(fork.claude_session_id, source.claude_session_id);
    assert.equal(fork.agent_id, source.agent_id);
    assert.equal(fork.cwd, source.cwd);
    await native().getByText('以上为继承的历史消息').first().waitFor();
    assert.equal(model.calls.length, start);
    await send('WB 分支私有消息');
    await until(() => rows('select status from cowork_sessions where id=?', fork.id)[0]?.status === 'completed', 'fork response');
    assert.equal(count('WB 分支私有消息'), 0);
    await session(page, title).filter({ hasNotText: '(1)' }).first().click();
    await waitMounted(desktop, title);
    assert.equal(await input().inputValue(), '保留原草稿');
    await capture(native(), 'branch-return');
  });
}

async function verifyReceipt({ desktop, model, step }) {
  await step('A4 / A8 · 整个应用重启后重复提交旧请求', async () => {
    const { page, rows } = desktop;
    const [source] = rows('select id,claude_session_id from cowork_sessions where title=?', title);
    const before = model.calls.length;
    await session(page, title).filter({ hasNotText: '(1)' }).first().click();
    const client = await waitMounted(desktop, title);
    const id = source.claude_session_id.slice(4);
    assert.equal((await submitNative(client, id)).value?.accepted, true);
    assert.equal((await submitNative(client, id, 'WB 冲突内容')).ok, false);
    assert.equal(model.calls.length, before);
    assert.equal(rows('select count(*) n from cowork_messages where session_id=? and content=?', source.id, nativePrompt)[0].n, 1);
  });
}

module.exports = { verifyBusiness, verifyReceipt, title, nativePrompt };
