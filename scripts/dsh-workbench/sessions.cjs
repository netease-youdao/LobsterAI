const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referenceClient, until } = require('./desktop.cjs');

const button = (page, name) => page.getByRole('button', { name, exact: true });
const session = (page, title) => page.getByRole('treeitem', { name: new RegExp('^' + title) });
const transcript = page => page.locator('[data-workbench-transcript]');
const mainTitle = 'WB-A 主任务';
const agentTitle = 'WB-B 研究任务';
const marker = 'WB-RESEARCH-ONLY';

async function compose(input, text, duringComposition) {
  await input.focus();
  const prefix = await input.evaluate(node => {
    node.setSelectionRange(node.value.length, node.value.length);
    window.compositionLog = [];
    for (const event of ['compositionstart', 'compositionupdate', 'compositionend']) {
      node.addEventListener(event, () => window.compositionLog.push(event), { once: true });
    }
    return node.value;
  });
  const page = input.page();
  const session = await page.context().newCDPSession(page);
  try {
    for (const part of ['ming', 'mingtian']) {
      await session.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length });
    }
    if (duringComposition) {
      await duringComposition();
      assert.equal(await input.evaluate(node => document.activeElement === node), true);
      assert.equal(await input.inputValue(), prefix + 'mingtian');
      assert.deepEqual(await page.evaluate(() => window.compositionLog), ['compositionstart', 'compositionupdate'],
        'Preview navigation committed the composition before confirmation');
    }
    await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
    await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
    await session.send('Input.insertText', { text });
  } finally {
    await session.detach();
  }
  assert.equal(await input.inputValue(), prefix + text);
  assert.deepEqual(await page.evaluate(() => window.compositionLog), ['compositionstart', 'compositionupdate', 'compositionend']);
}

async function dropFile(page, target, file, options = {}) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const box = await target.boundingBox();
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    const point = { x: box.x + Math.min(box.width / 2, 10), y: box.y + Math.min(box.height / 2, 10) };
    for (const type of ['dragEnter', 'dragOver', options.cancel ? 'dragCancel' : 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
      if (type === 'dragOver') await options.over?.();
      // CDP dragCancel alone ends the backend drag without sending a DOM
      // dragleave. Exercise the user's Escape path as well.
      if (type === 'dragCancel') await page.keyboard.press('Escape');
    }
  } finally {
    await cdp.detach();
  }
}

async function waitMounted(desktop, title) {
  const { native, page } = desktop;
  const client = await until(() => native(), 'DSH renderer');
  client.setDefaultTimeout(10_000);
  // Narrow headers keep a hidden copy of the title for measuring overflow.
  await client.getByText(title).filter({ visible: true }).first().waitFor();
  await until(() => transcript(page).evaluate(n => n.inert), 'active workbench');
  return client;
}

function currentTask(desktop, title) {
  return desktop.rows('select id,cwd,agent_id,status,claude_session_id from cowork_sessions where title like ?', title + '%')[0];
}

async function verifySessions({ desktop, profile, model, step, capture }) {
  const { page, input, rows, send, native } = desktop;
  const tree = page.getByRole('tree');
  const task = title => currentTask(desktop, title);
  const complete = title => until(() => task(title)?.status === 'completed', title + ' finished');
  const before = model.calls.length;
  await step('A1 · 外观设置、窄窗、收起侧栏和快捷键', async () => {
    const { app } = desktop;
    const resize = width => app.evaluate(({ BrowserWindow }, width) => {
      const win = BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(w.webContents.getURL()));
      win.setContentSize(width, 800);
      return win.getContentBounds().width;
    }, width);
    await button(page, '设置').click();
    await button(page, '外观').click();
    await button(page, '深色').click();
    await page.locator('html.dark').waitFor();
    await capture(page, 'appearance');
    await page.keyboard.press('Escape');
    const width = await resize(900);
    await button(page.getByRole('complementary'), '收起').first().click();
    await button(page, '展开').first().waitFor();
    await input().fill('窗口宽度检查');
    const send = button(page, '发送消息');
    const box = await send.boundingBox();
    assert(box && box.x > 0 && box.x + box.width <= width);
    await capture(page, 'dark-collapsed');
    await input().fill('');
    await page.keyboard.press('ControlOrMeta+b');
    await tree.waitFor();
    await resize(1280);
    return { width };
  });
  await step('A1 / A3 · 两个智能体共用目录、输入法组合、拖放一次', async () => {
    const agent = await page.evaluate(cwd => window.electron.agents.create({
      name: '研究助手', systemPrompt: 'WB-RESEARCH-ONLY', workingDirectory: cwd, skillIds: [],
    }), profile.cwd);
    assert(agent.id);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await input().waitFor();
    await send(mainTitle);
    await complete(mainTitle);
    await waitMounted(desktop, mainTitle);
    await native().locator('body[data-ds-dark-theme]').waitFor();
    await capture(native(), 'dark-session');
    assert.equal(task(mainTitle).agent_id, 'main');
    await input().fill('独立草稿 A');
    await button(tree, '新建任务').last().click();
    await page.getByRole('button', { name: /选择 Agent: 研究助手/ }).waitFor();
    await input().fill(agentTitle);
    const start = model.calls.length;
    await input().evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true,
    })));
    assert.equal(await input().inputValue(), agentTitle);
    const file = path.join(profile.cwd, 'WB-note.txt');
    fs.writeFileSync(file, '工作台附件');
    await dropFile(page, input(), file);
    await button(page, '移除').waitFor();
    assert.equal(await button(page, '移除').count(), 1);
    assert.equal(model.calls.length, start);
    await input().press('Enter');
    await complete(agentTitle);
    await waitMounted(desktop, agentTitle);
    const calls = model.calls.slice(before).filter(c => c.tools.length);
    assert.equal(calls.length, 2);
    assert(!JSON.stringify(calls[0].messages).includes(marker));
    assert(JSON.stringify(calls[1].messages).includes(marker));
    const message = calls[1].messages.find(m => m.role === 'user' && JSON.stringify(m).includes(agentTitle));
    assert(message);
    assert.equal(JSON.stringify(message).split('WB-note.txt').length, 2);
    assert.equal(task(agentTitle).agent_id, agent.id);
    assert.equal(task(mainTitle).cwd, task(agentTitle).cwd);
    assert.notEqual(task(mainTitle).claude_session_id, task(agentTitle).claude_session_id);
    return { turns: calls.length, attachments: 1, agents: 2 };
  });
  await step('A3 · 快速切换、迟到回复和独立草稿', async () => {
    const message = 'WB-B 后台生成';
    model.reply(message, { text: '仅属于研究助手的完成回执', delay: 2800 });
    await send(message);
    await until(() => task(agentTitle).status === 'running', 'research running');
    await input().fill('独立草稿 B');
    for (const title of [mainTitle, agentTitle, mainTitle]) await session(page, title).click();
    await waitMounted(desktop, mainTitle);
    await complete(agentTitle);
    assert.equal(await input().inputValue(), '独立草稿 A');
    assert(!(await native().locator('body').innerText()).includes('仅属于研究助手的完成回执'));
    const [saved] = rows('select session_id from cowork_messages where content=?', '仅属于研究助手的完成回执');
    assert.equal(saved.session_id, task(agentTitle).id);
    await session(page, agentTitle).click();
    await waitMounted(desktop, agentTitle);
    assert.equal(await input().inputValue(), '独立草稿 B');
    await native().getByText('仅属于研究助手的完成回执').first().waitFor();
    await capture(native(), 'background');
  });
  await step('A3 / A4 · 拒绝越界操作、核实答复和磁盘', async () => {
    const prompt = 'WB 请求写入';
    const file = path.join(profile.dir, 'outside-project.txt');
    const start = model.calls.length;
    model.reply(prompt, { tool: 'write', args: {
      file_path: file, content: 'demo', sandbox_permissions: 'danger-full-access', justification: '仅供工作台隔离验收',
    } });
    await send(prompt);
    await button(page, '拒绝').waitFor();
    assert.equal(await transcript(page).evaluate(n => n.inert), false);
    await capture(page, 'approval');
    await button(page, '拒绝').click();
    await complete(agentTitle);
    await waitMounted(desktop, agentTitle);
    assert(!fs.existsSync(file));
    assert.equal(model.calls.length - start, 2);
    assert.match(JSON.stringify(model.calls.at(-1).messages.at(-1)), /reject|denied/i);
    assert.equal(rows("select count(*) n from cowork_messages where type='tool_result' and session_id=?", task(agentTitle).id)[0].n, 1);
  });
  await step('A8 · 伪造目标和旧会话提交被拒绝', async () => {
    const start = model.calls.length;
    const result = await native().evaluate(async id => {
      const responses = [];
      for (const sessionId of ['session-unbound', id]) {
        const method = 'session/prompt';
        const res = await fetch('/api/' + method, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rpcId: crypto.randomUUID(), type: 'client-request', method,
            payload: { args: { request: { sessionId, requestId: crypto.randomUUID(),
              content: [{ type: 'text', text: 'WB 无效操作' }] } } } }),
        }).catch(() => null);
        if (res?.status === 403) responses.push(false);
        else responses.push(res?.ok ? (await res.json()).result.ok : null);
      }
      return responses;
    }, task(mainTitle).claude_session_id.replace(/^dsh:/, ''));
    assert.deepEqual(result, [false, false]);
    assert.equal(model.calls.length, start);
    assert.equal(rows("select count(*) n from cowork_messages where content like '%WB 无效操作%'")[0].n, 0);
  });

  await step('A3 · 外部会话在共用目录中确认归属，拒绝错绑和重复确认', async () => {
    const ref = await referenceClient(desktop, agentTitle);
    const title = 'WB 未绑定外部会话';
    let nativeId;
    let lists;
    try {
      // Use the separate DSH client to verify the Host filter itself,
      // independently from the workbench's own post-response access check.
      lists = await ref.client.evaluate(async id => {
        async function list(_request) {
          const method = 'session/list';
          const response = await fetch('/api/' + method, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'client-request', method, rpcId: crypto.randomUUID(), payload: { args: { _request } } }),
          });
          const { result } = await response.json();
          if (!result.ok) throw new Error('Failed to read DSH list');
          return result.value.items.map(item => item.sessionId);
        }
        const all = await list({});
        const selected = await list({ lobsterSessionId: id });
        const missing = await list({ lobsterSessionId: crypto.randomUUID() });
        return { all: all.length, selected: selected.length, matched: selected[0] === id, missing: missing.length };
      }, task(agentTitle).claude_session_id.slice(4));
      assert(lists.all >= 2 && lists.selected === 1 && lists.matched && lists.missing === 0);
      nativeId = await ref.client.evaluate(async ({ cwd, title }) => {
        async function call(method, request) {
          const response = await fetch('/api/' + method, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'client-request', method, rpcId: crypto.randomUUID(), payload: { args: { request } } }),
          });
          const { result } = await response.json();
          if (!result.ok) throw new Error(method + ': ' + result.error?.message);
          return result.value;
        }
        const { sessionId } = await call('session/create', { cwd, agentPreset: 'lobsterai' });
        await call('session/selectModel', { sessionId, provider: 'openai', model: 'workbench-local' });
        await call('session/prompt', { sessionId, requestId: crypto.randomUUID(), mode: 'queue', content: [{ type: 'text', text: title }] });
        return sessionId;
      }, { cwd: profile.cwd, title });
    } finally {
      await ref.close();
    }
    const external = () => rows(
      'select id,title,agent_id,source,status,permission_preset from cowork_sessions where claude_session_id=?', 'dsh:' + nativeId,
    )[0];
    await until(() => external()?.status === 'completed', 'external prompt sync');
    const { id, title: importedTitle, source } = external();
    assert.equal(source, 'dsh-external');
    const owner = task(agentTitle).agent_id;
    const choices = await page.evaluate(id => window.electron.dshHost.workbench.agentChoices(id), id);
    assert.deepEqual(choices?.map(agent => agent.id).sort(), ['main', owner].sort());
    const confirm = agentId => page.evaluate(([id, agent]) => window.electron.dshHost.workbench.confirmAgent(id, agent), [id, agentId]);
    assert.equal(await confirm('unknown-agent'), false);
    const start = model.calls.length;
    await tree.getByText(importedTitle, { exact: true }).click();
    const prompt = page.getByRole('group').filter({ hasText: '多个智能体共用这个目录' }).last();
    await button(prompt, '研究助手').waitFor();
    await capture(page, 'external-owner');
    await button(prompt, '研究助手').click();
    await prompt.waitFor({ state: 'hidden' });
    assert.equal(external().agent_id, owner);
    assert.equal(external().permission_preset, 'read-only');
    assert.equal(await confirm('main'), false);
    assert.equal(model.calls.length, start);
    await send('WB 已经确认归属');
    await until(() => model.calls.length > start && external().status === 'completed', 'confirmed followup');
    assert(JSON.stringify(model.calls.at(-1).messages).includes(marker));
    assert.equal(external().agent_id, owner);
    assert.equal(external().permission_preset, 'read-only');
    return { lists, choices: choices.length, calls: model.calls.length - start, permission: external().permission_preset };
  });
}

module.exports = { verifySessions, waitMounted, dropFile, compose, button, session, transcript, currentTask, mainTitle, agentTitle };
