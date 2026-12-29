const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { modelId } = require('./model.cjs');
const { button, currentTask } = require('./sessions.cjs');

const childModel = { id: 'workbench-child', name: 'Workbench Child' };
const reviewer = 'wb-reviewer';
const editor = 'wb-editor';
const forms = [
  { tab: '子智能体', id: 'subagent', values: { depth: '1', capacity: '2' } },
  { tab: 'Agent 循环', id: 'agent-loop', values: { parallel: '3' } },
  { tab: '终端', id: 'shell', values: { timeout: '12345', output: '123456' } },
];

function prepareModels(profile) {
  const db = sqlite(profile.dbPath, { fileMustExist: true });
  try {
    const config = JSON.parse(db.prepare("SELECT value FROM kv WHERE key='app_config'").get().value);
    for (const list of [config.providers.openai.models, config.model.availableModels]) {
      list.push({ ...list[0], ...childModel });
      for (const id of [reviewer, editor]) list.push({ ...list[0], id, name: id });
    }
    db.prepare("UPDATE kv SET value=? WHERE key='app_config'").run(JSON.stringify(config));
  } finally {
    db.close();
  }
}

// Exercise the native controls inside the actual DSH webview, without writing
// any configuration through RPC or relying on files in the profile.
async function openSettings({ page, app }, capture) {
  await button(page, '设置').first().click();
  await button(page, '插件').first().click();
  await page.getByText('正在加载插件列表…').waitFor({ state: 'hidden', timeout: 60000 });
  const card = page.locator('[data-advanced-plugin-settings]');
  const expand = button(card, '高级设置');
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');
  assert.equal(await card.locator('webview').count(), 0);
  if (capture) {
    const search = page.getByRole('textbox', { name: '搜索插件' });
    await search.fill('终端');
    await card.getByText('终端', { exact: true }).waitFor();
    assert.equal(await card.getByText('子智能体').count(), 0);
    await search.fill('');
    await card.getByText('子智能体 · Agent 循环 · 终端').waitFor();
    await search.blur();
    await capture(page, 'advanced-collapsed');
  }
  await expand.click();
  const guest = card.locator('webview');
  await guest.waitFor({ state: 'attached' });
  const id = await until(() => guest.evaluate(node => {
    try { return node.getWebContentsId(); } catch { return null; }
  }), 'settings guest');

  const inspect = (form, action, edits) => app.evaluate(({ webContents }, params) => {
    const wc = webContents.fromId(params.id);
    if (wc?.getType() !== 'webview') return null;
    return wc.executeJavaScript('(' + function visit({ form, action, edits, model }) {
      const root = document.querySelector('[data-plugin-item-detail="' + form.id + '"] [data-plugin-config]');
      const save = root && [...root.querySelectorAll('button')].find(el => el.innerText.trim() === '保存');
      if (!save || !save.getClientRects().length) return null;
      const values = {};
      for (const key of Object.keys(form.values)) {
        const input = document.getElementById('plugin-config-' + form.id + '-' + key);
        if (!input || input.disabled || !input.getClientRects().length) return null;
        if (edits?.[key] !== undefined) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, edits[key]);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        values[key] = input.value;
      }
      const select = root.querySelector('button[aria-haspopup="menu"]');
      if (action === 'menu') select.click();
      if (action === 'choose') {
        const option = [...document.querySelectorAll('span[title]')].find(el => el.title === model);
        if (!option) return null;
        option.click();
      }
      if (action === 'save' && !save.disabled) {
        save.scrollIntoView({ block: 'nearest' });
        save.click();
      }
      return { values, disabled: save.disabled, model: select?.innerText };
    } + ')(' + JSON.stringify(params) + ')');
  }, { id, form, action, edits, model: childModel.name });

  return {
    id, inspect,
    async select(form) {
      await button(card, form.tab).click();
      const state = await until(() => inspect(form), form.tab + ' editable');
      await guest.waitFor();
      assert.equal(await guest.evaluate(node => node.getWebContentsId()), id);
      return state;
    },
    async close() {
      await expand.click();
      await guest.waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await card.waitFor({ state: 'hidden' });
    },
  };
}

async function verifyAdvancedSettings({ desktop, model, profile, capture, step, relaunch }) {
  await step('高级设置 · 默认收起、搜索、原生表单校验和保存', async () => {
    const { id, inspect, select, close } = await openSettings(desktop, capture);
    for (const form of forms) {
      const initial = await select(form);
      assert(initial.disabled);
      if (form === forms[0]) {
        assert.equal(initial.values.depth, '4');
        await inspect(form, 'edit', { depth: '-1' });
        await until(async () => (await inspect(form))?.values.depth === '-1', 'invalid depth');
        assert((await inspect(form)).disabled);
        await inspect(form, 'menu');
        await until(() => inspect(form, 'choose'), 'second local model');
      }
      await inspect(form, 'edit', form.values);
      await until(async () => (await inspect(form))?.disabled === false, form.tab + ' dirty');
      await inspect(form, 'save');
      await until(async () => (await inspect(form))?.disabled, form.tab + ' saved');
      await capture(desktop.page, 'advanced-' + form.id, id);
    }
    await close();
  });

  const d = await relaunch();
  await step('高级设置 · 重启后回读三个页面的设置', async () => {
    const { select, close } = await openSettings(d);
    for (const form of forms) {
      const state = await select(form);
      assert.deepEqual(state.values, form.values);
      assert(state.disabled);
      if (form === forms[0]) assert(state.model.includes(childModel.name));
    }
    await close();
    return forms.map(({ id, values }) => ({ id, values }));
  });

  await step('子任务 · 默认模型与一层委派限制实际生效', async () => {
    const title = 'WB-高级设置委派';
    const marker = randomUUID();
    const start = model.calls.length;
    model.reply(call => call.model === modelId, { tool: 'subagent', args: { description: '独立复核', prompt: marker } });
    await d.send(title);
    await until(() => model.calls.length >= start + 4 && currentTask(d, title)?.status === 'completed', 'child and parent', 60000);
    const calls = model.calls.slice(start);
    const parent = calls.find(c => c.model === modelId);
    const child = calls.find(c => c.model === childModel.id && JSON.stringify(c.messages).includes(marker));
    assert(parent?.tools.some(t => t.name === 'subagent'));
    assert(child);
    assert(!child.tools.some(t => t.name === 'subagent'));
    return { parent: parent.model, child: child.model, calls: calls.length };
  });

  await step('专家协作 · 普通子任务限制为一层时，按白名单委派两层并各用自己的模型', async () => {
    const title = 'WB-专家链式委派';
    const created = await d.page.evaluate(async ({ cwd, reviewer, editor }) => {
      const agents = window.electron.agents;
      const create = (id, name, allowed) => agents.create({
        id, name, description: name, systemPrompt: 'ROLE-' + id, model: 'openai/' + id,
        workingDirectory: cwd, skillIds: [], subagentCollaborationMode: 'allowlist', subagentAllowAgentIds: allowed,
      });
      const second = await create(editor, '编辑专家', []);
      const first = await create(reviewer, '复核专家', [editor]);
      const main = await agents.update('main', { subagentCollaborationMode: 'allowlist', subagentAllowAgentIds: [reviewer] });
      return [main?.id, first?.id, second?.id];
    }, { cwd: profile.cwd, reviewer, editor });
    assert.deepEqual(created, ['main', reviewer, editor]);
    await button(d.page, '新建任务').first().click();
    const start = model.calls.length;
    // Simulate a caller including the generic route on a named delegation.
    model.reply(call => call.model === modelId, { tool: 'subagent', args: {
      agent_id: reviewer, provider: 'openai', model: childModel.id, description: '复核', prompt: '请复核并委派编辑。',
    } });
    model.reply(call => call.model === reviewer, { tool: 'subagent', args: {
      agent_id: editor, description: '编辑', prompt: '请检查排版。',
    } });
    await d.send(title);
    await until(() => model.calls.slice(start).some(c => c.model === editor)
      && currentTask(d, title)?.status === 'completed', 'specialist chain', 60000);
    const calls = model.calls.slice(start);
    assert(!calls.some(c => c.model === childModel.id));
    for (const id of [reviewer, editor]) {
      const call = calls.find(c => c.model === id);
      assert(JSON.stringify(call.messages).includes('ROLE-' + id));
      assert.equal(call.tools.some(tool => tool.name === 'subagent'), id === reviewer);
    }
    // The parent can finish before the desktop has synchronized the nested run.
    const rootId = currentTask(d, title).id;
    const completed = await until(async () => {
      const { success, runs, error } = await d.page.evaluate(id => window.electron.cowork.listSubagentSessions(id), rootId);
      assert(success, error);
      if (runs.length === 2 && runs.every(run => run.status === 'done')) return runs.map(run => run.agentId).sort();
    }, 'both specialists reported done');
    assert.deepEqual(completed, [editor, reviewer]);
    const bindings = d.rows('select * from dsh_subagent_agent_bindings where root_cowork_session_id=?', rootId);
    assert.equal(bindings.length, 2);
    assert.equal(bindings.find(b => b.target_agent_id === editor).parent_dsh_session_id,
      bindings.find(b => b.target_agent_id === reviewer).child_session_id);
    return { models: [...new Set(calls.map(c => c.model))], completed, specialistBindings: bindings.length };
  });
}

module.exports = { prepareModels, verifyAdvancedSettings };
