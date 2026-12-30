const assert = require('node:assert/strict');
const artifactUI = require('./artifact-ui.cjs');
const { randomUUID } = require('node:crypto');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { waitForArtifact } = require('./panels.cjs');
const { button, session, currentTask, waitMounted, transcript } = require('./sessions.cjs');

const title = 'WB-22 插件管理';
const other = 'WB-22 原任务';
const legacy = 'WB-22 旧记录';
const archived = '原有内容完整保留';
const extension = 'dsh-context';
const draft = '停用期间的草稿';

async function checkArtifactPlugins(page, client, contextEnabled, capture) {
  await button(client, '打开预览面板').click();
  const guide = await waitForArtifact(page, client);
  const entries = guide.getByRole('group', { name: '插件', exact: true });
  await entries.getByRole('button', { name: /游戏工坊.*游戏墙/ }).waitFor();
  assert.equal(await button(entries, '上下文').count(), contextEnabled ? 1 : 0);
  await capture(client, contextEnabled ? 'artifact-enabled' : 'artifact-disabled');
  await artifactUI.collapse(page, client);
  await button(client, '打开预览面板').waitFor();
}

async function setEnabled(page, enabled) {
  const result = await page.evaluate(async ({ name, enabled }) => {
    const host = window.electron.dshHost;
    const result = await host.setPluginEnabled(name, enabled);
    if (!result.ok) return { ok: false, code: result.code };
    const registered = (await host.listPlugins()).plugins.find(p => p.name === name);
    return { ok: result.ok, enabled: registered?.enabled };
  }, { name: extension, enabled });
  assert.deepEqual(result, { ok: true, enabled });
}

function seedHistory(profile) {
  const database = sqlite(profile.dbPath, { fileMustExist: true });
  try {
    const id = randomUUID();
    const now = Date.now() - 5000;
    database.transaction(() => {
      database.prepare('INSERT INTO cowork_sessions(id,title,cwd,status,agent_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, legacy, profile.cwd, 'completed', 'main', now, now);
      const insert = database.prepare('INSERT INTO cowork_messages(id,session_id,type,content,created_at) VALUES(?,?,?,?,?)');
      insert.run(randomUUID(), id, 'user', '上一版本的问题', now);
      insert.run(randomUUID(), id, 'assistant', archived, now + 1);
    })();
  } finally {
    database.close();
  }
}

async function verifyBoundaries({ desktop, model, step, profile, capture }) {
  const { page, input, send } = desktop;
  const start = model.calls.length;
  await step('A8 · 限制列表和历史读取，禁止插件调整权限、模型和代答', async () => {
    for (const name of [other, title]) {
      if (name === title) await page.getByRole('button', { name: /新建任务/ }).first().click();
      await send(name);
      await until(() => currentTask(desktop, name)?.status === 'completed', 'completed ' + name);
      await waitMounted(desktop, name);
    }
    const id = name => currentTask(desktop, name).claude_session_id.slice(4);
    const client = desktop.native();
    const results = await client.evaluate(async ({ current, old }) => {
      const call = async (method, args) => {
        const response = await fetch('/api/' + method, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', method, rpcId: crypto.randomUUID(), payload: { args } }),
        });
        if (!response.ok) return { status: response.status };
        const { result } = await response.json();
        return { status: response.status, value: result?.value };
      };
      const list = await call('session/list', { _request: {} });
      const statuses = [];
      for (const [method, request] of [
        ['session/projections', { sessionId: old }],
        ['session/events', { address: { sessionId: old, kind: 'session' } }],
        ['permissionPresets/set', { sessionId: current, preset: 'danger-full-access' }],
        ['session/selectModel', { sessionId: current, model: 'wrong' }],
        ['userQuestions/answer', { sessionId: current, id: 'expired' }],
        ['session/cancel', { sessionId: current }],
      ]) statuses.push((await call(method, { request })).status);
      const own = await call('session/projections', { request: { sessionId: current } });
      return { statuses, list: list.value.items.map(x => x.sessionId), own: own.status };
    }, { current: id(title), old: id(other) });
    assert.deepEqual(results.list, [id(title)]);
    assert.equal(results.own, 200);
    assert.deepEqual(results.statuses, Array(6).fill(403));
    assert.equal(model.calls.length - start, 2);
    return { visible: results.list.length, denied: results.statuses.length };
  });
  if (profile.versions[extension]) {
    await step('A2 / A8 · 停用已安装插件并继续在当前会话输入', async () => {
      const tab = desktop.native().getByRole('tab', { name: '上下文', exact: true });
      await tab.click();
      await desktop.native().getByText('上下文统计', { exact: true }).first().waitFor();
      await input().fill(draft);
      await setEnabled(page, false);
      assert.equal(await input().inputValue(), draft);
      await capture(page, 'disable-plugin');
      assert.equal(model.calls.length - start, 2);
    });
  }
}

async function verifyDisabled({ desktop, model, step, profile, capture }) {
  const { page, rows } = desktop;
  const before = model.calls.length;
  await step('A7 · 缺失本机绑定的旧历史按原路径打开', async () => {
    await session(page, legacy).first().click();
    await page.getByText(archived).first().waitFor();
    assert.equal(await transcript(page).evaluate(node => node.inert), false);
    const task = currentTask(desktop, legacy);
    assert.equal(rows('select id from cowork_messages where session_id=?', task.id).length, 2);
    assert.equal(rows('select * from local_dsh_session_bindings where cowork_session_id=?', task.id).length, 0);
    assert.equal(model.calls.length, before);
    await capture(page, 'legacy');
  });
  if (!profile.versions[extension]) return;
  await step('A2 / A8 · 重启后停用生效，历史可读，重新启用', async () => {
    await session(page, title).first().click();
    const client = await waitMounted(desktop, title);
    await client.getByText('工作台测试完成').first().waitFor();
    assert.equal(await client.getByRole('tab', { name: '上下文', exact: true }).count(), 0);
    await capture(client, 'without-plugin');
    await checkArtifactPlugins(page, client, false, capture);
    await setEnabled(page, true);
    assert.equal(model.calls.length, before);
  });
}

async function verifyEnabled({ desktop, model, step, profile, capture }) {
  if (!profile.versions[extension]) return;
  await step('A2 · 启用后再次打开原记录，插件统计仍只有一轮', async () => {
    const before = model.calls.length;
    await session(desktop.page, title).first().click();
    const client = await waitMounted(desktop, title);
    await checkArtifactPlugins(desktop.page, client, true, capture);
    await client.getByRole('tab', { name: '上下文', exact: true }).click();
    await client.getByRole('button', { name: /^1 轮次/ }).waitFor();
    await capture(client, 'enabled');
    assert.equal(model.calls.length, before);
    assert.equal(desktop.rows("select id from cowork_messages where type='user' and content=?", title).length, 1);
  });
}

module.exports = { verifyBoundaries, seedHistory, verifyDisabled, verifyEnabled };
