const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referenceClient, setEmergencyDisabled, until } = require('./desktop.cjs');
const artifactUI = require('./artifact-ui.cjs');
const { waitForArtifact, waitForPluginPanel } = require('./panels.cjs');

const title = 'WB-01 本地验收';
const textButton = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const saved = 'Release check';
const design = [
  'const root = I(null, {type:"frame", name:"Review", width:390, height:844, layout:"vertical", padding:24,',
  'fill:[{type:"solid", color:"#F6F8FF"}]});',
  'I(root, {type:"text", name:"Release", content:"Workspace", width:320, height:42,',
  'fontFamily:"Inter, system-ui, sans-serif", fontSize:30, fontWeight:700, lineHeight:1.2,',
  'fill:[{type:"solid", color:"#193863"}]});',
].join(' ');

async function checkContext(client) {
  await tab(client, '上下文').click();
  await client.getByText('上下文统计', { exact: true }).first().waitFor();
  await client.getByRole('button', { name: /^1 轮次/ }).waitFor();
  await client.getByRole('button', { name: /^1 步数/ }).waitFor();
  await tab(client, '对话').click();
}

async function openFromHistory(client) {
  const edit = textButton(client, '编辑画布').last();
  if (!await edit.isVisible()) {
    const group = client.locator('[data-turn-process-tool-calls="2"]').first();
    if (await group.getAttribute('aria-expanded') !== 'true') await group.click();
    const tools = textButton(client, '已调用工具').last();
    await tools.or(edit).first().waitFor();
    if (!await edit.isVisible()) await tools.click();
  }
  await edit.click();
  await client.getByRole('dialog', { name: /OpenPencil/ }).waitFor({ timeout: 12_000 });
}

async function readyCanvas(editor) {
  // The iframe paints a canvas before the editor bridge attaches the document.
  // Only a ready, editable frame is focusable and reports a saved revision.
  const canvas = editor.frameLocator('iframe[tabindex="0"]').locator('canvas').first();
  await canvas.waitFor({ timeout: 20_000 });
  await editor.getByText('已保存', { exact: true }).waitFor();
  assert(await textButton(editor, '保存').isDisabled());
  return canvas;
}

async function editCanvas(client, file, onDirty) {
  const editor = client.getByRole('dialog', { name: /OpenPencil/ });
  const canvas = await readyCanvas(editor);
  const save = textButton(editor, '保存');
  // OpenPencil renders its layer tree into the same canvas. Fixed 1280x800 fixture,
  // first text layer after the automatic mobile status bar.
  await canvas.dblclick({ position: { x: 94, y: 510 } });
  await client.keyboard.press('ControlOrMeta+a');
  await client.keyboard.type(saved);
  await client.keyboard.press('Enter');
  await until(() => save.isEnabled(), 'layer rename', 4000);
  if (onDirty) await onDirty();
  await client.keyboard.press('ControlOrMeta+z');
  await until(() => save.isDisabled(), 'undo', 4000);
  await client.keyboard.press('ControlOrMeta+Shift+z');
  await save.click();
  await until(() => fs.readFileSync(file, 'utf8').includes(saved), 'disk save');
  await textButton(editor, '关闭').click();
}

async function activeGuest(page, label) {
  const guest = page.locator('webview:visible').last();
  try {
    const id = await until(() => guest.evaluate(node => node.getWebContentsId()).catch(() => 0), label);
    return { id, guest };
  } catch (error) {
    // The parent hides the guest until it confirms the requested panel.
    // Report only state flags, never the guest URL, credentials or page text.
    const status = await page.locator('webview').last().evaluate(node => node.executeJavaScript(`(() => {
      const data = document.documentElement.dataset;
      const params = new URLSearchParams(location.hash.slice(1));
      return {
        complete: document.readyState === 'complete',
        embed: params.get('lobster-embed') === '1',
        requested: !!params.get('panel'),
        booted: !!window.__DSH_BOOT__,
        ready: data.lobsterEmbedReady === 'true',
        missing: data.lobsterEmbedReady === 'missing',
        matched: data.lobsterEmbedTarget === (params.get('panelKind') || 'main') + ':' + params.get('panel')
          + (params.has('panelModule') ? '|' + params.get('panelModule') : ''),
        framed: !!document.querySelector('iframe'),
      };
    })()`), undefined, { timeout: 1500 }).catch(() => null);
    throw new Error(`Timed out waiting for ${label} ${JSON.stringify(status)}`, { cause: error });
  }
}

async function templateDraft({ page, app, input }) {
  const note = '保留这条笔记';
  await input().fill(note);
  await textButton(page, '歸藏设计').click();
  // This plugin renders a second-origin iframe inside an Electron guest which
  // Playwright does not expose as a Page. Locate the actual template in that frame.
  const { id } = await activeGuest(page, 'plugin guest');
  await until(() => app.evaluate(async ({ webContents }, guestId) => {
    const wc = webContents.fromId(guestId);
    if (!wc) return false;
    for (const frame of wc.mainFrame.frames) {
      const clicked = await frame.executeJavaScript('(' + function chooseTemplate() {
        const buttons = document.querySelectorAll('button,a,[role=button]');
        const target = Array.from(buttons).find(b => b.innerText?.includes('/guizang-ppt-skill'));
        if (!target) return false;
        target.click();
        return true;
      }.toString() + ')()').catch(() => false);
      if (clicked) return true;
    }
    return false;
  }, id), 'Guizang template');
  await until(async () => (await input().inputValue()).startsWith('/guizang-ppt-skill '), 'template in composer');
  const result = await input().inputValue();
  assert(result.endsWith(note), 'Switching to the template lost a recent edit');
  assert.equal(result.lastIndexOf('/guizang-ppt-skill '), 0, 'Template was inserted more than once');
  assert.equal(result.indexOf(note), result.length - note.length, 'Existing draft was duplicated');
  await input().fill('');
}

async function changeSlider(client, amount) {
  const slider = client.getByRole('slider').first();
  await slider.waitFor();
  await slider.press('Home');
  for (let i = 10; i < amount; i += 5) await slider.press('ArrowRight');
  const budget = (amount * 60 + 300).toLocaleString('en-US').replace(',', ',?');
  await client.getByText(new RegExp(budget)).first().waitFor({ timeout: 4000 });
}

async function verifyPlugins(ctx) {
  const { desktop, model, profile, step, capture } = ctx;
  const { page, input, send, rows, native } = desktop;
  const active = () => rows('select id,status,cwd from cowork_sessions order by created_at desc limit 1')[0];
  const complete = async (start, count) => {
    await until(() => model.calls.length >= start + count && active()?.status === 'completed', 'DSH response');
    assert.equal(model.calls.length - start, count);
  };
  await step('A1 / A4 · 首页、发送一次与实际模型', async () => {
    await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
    await until(() => native(), 'DSH client');
    await capture(page, 'home');
    await send(title);
    await complete(0, 1);
    assert.equal(fs.realpathSync(active().cwd), fs.realpathSync(profile.cwd));
    assert.equal(rows('select count(*) as n from cowork_sessions')[0].n, 1);
    assert.equal(model.calls[0].messages.filter(m => m.role === 'user' && JSON.stringify(m).includes(title)).length, 1);
    const client = await until(() => native(), 'workbench');
    client.setDefaultTimeout(10_000);
    await client.getByText('工作台测试完成', { exact: true }).first().waitFor();
    assert.equal(await client.evaluate(() => typeof window.electron), 'undefined');
    await capture(client, 'session');
    return { calls: 1, model: model.calls[0].model };
  });
  if (!profile.versions['dsh-context']) return;
  await step('A2 · 全局上下文统计和历史返回', async () => {
    await page.getByRole('complementary').getByRole('button', { name: /上下文/ }).click();
    const { id, guest } = await activeGuest(page, 'context guest');
    const bounds = await guest.boundingBox();
    const stats = await until(() => desktop.app.evaluate(async ({ webContents }, id) => {
      return webContents.fromId(id)?.executeJavaScript('(' + function dashboard() {
        const text = document.body.innerText;
        if (!text.includes('上下文洞察') || !/轮次\s*1/.test(text)) return;
        const buttons = Array.from(document.querySelectorAll('button'));
        if (text.includes('预览版说明')) {
          buttons.find(b => b.innerText.trim() === '继续')?.click();
          return;
        }
        const week = buttons.find(b => b.innerText.replace(/\s/g, '') === '近7天');
        if (!week) return;
        const box = week.getBoundingClientRect();
        if (document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button') !== week) return;
        if (week.getAttribute('aria-pressed') !== 'true') {
          week.click();
          return;
        }
        return { width: innerWidth, height: innerHeight, weekButton: Math.round(box.x) };
      }.toString() + ')()');
    }, id), 'unobstructed global context count');
    assert(Math.abs(bounds.width - stats.width) <= 1 && Math.abs(bounds.height - stats.height) <= 1,
      'Context viewport ' + JSON.stringify({ bounds, stats }));
    assert(stats.weekButton > stats.width / 2);
    await capture(page, 'global-context', id);
    await page.getByRole('treeitem', { name: new RegExp(title) }).first().click();
    const client = await until(() => native(), 'workbench return');
    await client.getByText('工作台测试完成').first().waitFor();
    assert.equal(model.calls.length, 1);
    return stats;
  });
  await step('A2 · 同一会话在工作台和完整 DSH 核对 Context', async () => {
    const ref = await referenceClient(desktop, title);
    try {
      await checkContext(ref.client);
      await checkContext(native());
      assert.equal(model.calls.length, 1);
    } finally {
      await ref.close();
    }
  });
  if (profile.versions['dsh-guizang-design']) await step('A2 · 歸藏设计快速切页和草稿合并', async () => {
    await templateDraft(desktop);
    assert.equal(model.calls.length, 1);
    const client = await until(() => native(), 'return to native session');
    await client.getByText('工作台测试完成', { exact: true }).first().waitFor();
    client.setDefaultTimeout(12_000);
  });
  if (profile.versions['dsh-guizang-design']) await step('A2 · 丢失插件 dom-ready 后仍能打开面板并合并草稿', async () => {
    await page.evaluate(() => {
      window.workbenchMissedReady = false;
      document.addEventListener('dom-ready', event => {
        if (event.target.tagName !== 'WEBVIEW') return;
        window.workbenchMissedReady = true;
        event.stopImmediatePropagation();
      }, { capture: true, once: true });
    });
    await templateDraft(desktop);
    assert.equal(await page.evaluate(() => window.workbenchMissedReady), true);
    assert.equal(model.calls.length, 1);
    const client = await until(() => native(), 'return after plugin loading');
    await client.getByText('工作台测试完成', { exact: true }).first().waitFor();
  });
  if (profile.versions['dsh-zh-slash']) {
    await step('A2 · 顿号、插件原生输入扩展和保留龙虾草稿', async () => {
      const before = model.calls.length;
      await input().fill('');
      await input().focus();
      await page.keyboard.insertText('、');
      await until(async () => await input().inputValue() === '/', 'converted prefix', 3500);
      await textButton(page, '打开插件输入框').click();
      await textButton(page, '返回龙虾输入框').waitFor();
      const editor = native().locator('[data-composer-input][contenteditable=true]:visible').first();
      await editor.click();
      await native().keyboard.insertText('、');
      await until(async () => (await editor.innerText()).includes('/'), 'native slash');
      await capture(native(), 'plugin-composer');
      await native().keyboard.press('Escape');
      await native().keyboard.press('ControlOrMeta+a');
      await native().keyboard.press('Backspace');
      await textButton(page, '返回龙虾输入框').click();
      await input().waitFor();
      assert.equal(await input().inputValue(), '/');
      await input().fill('');
      assert.equal(before, model.calls.length);
    });
  }
  const callTool = async (prompt, tool, args, count = 2) => {
    const start = model.calls.length;
    model.reply(prompt, { tool, args });
    await send(prompt);
    await complete(start, count);
    assert(model.calls[start].tools.some(t => t.name === tool), tool + ' not registered');
    for (const call of model.calls.slice(start + 1)) {
      const last = call.messages.at(-1);
      assert(last.type === 'function_call_output' || last.role === 'tool');
      const result = last.output ?? last.content;
      assert(!/^error[: ]/i.test(result), String(result).slice(0, 150));
    }
  };
  if (profile.versions['deep-view']) {
    await step('A2 · 陌生插件 Deep View 同任务双端交互', async () => {
      await callTool('WB 预算估算', 'show_view', { title: '预算估算', view: {
        type: 'stack', children: [
          { type: 'slider', id: 'people', label: '人数', min: 10, max: 50, value: 20, step: 5 },
          { type: 'metric', label: '预算', value: { '=': 'people * 60 + 300' } },
        ],
      } });
      const before = model.calls.length;
      const ref = await referenceClient(desktop, title);
      try {
        await changeSlider(ref.client, 30);
        await changeSlider(native(), 30);
        await capture(native(), 'view');
      } finally {
        await ref.close();
      }
      assert.equal(before, model.calls.length);
    });
  }
  if (profile.versions['deep-view']) {
    await step('A2 / A4 · Deep View 待答卡经当前会话提交一次', async () => {
      const start = model.calls.length;
      const prompt = 'WB 确认交付';
      model.reply(prompt, { tool: 'show_view', args: {
        title: '确认交付', view: { type: 'confirm', id: 'review', confirmLabel: '本地确认', cancelLabel: '修改方案' },
      } });
      await send(prompt);
      const client = native();
      const confirm = textButton(client, '本地确认').first();
      await confirm.waitFor({ timeout: 20_000 });
      await until(() => active()?.status === 'completed', 'pending view completed');
      assert.equal(model.calls.length, start + 1);
      await capture(client, 'pending-card');
      await confirm.click();
      await complete(start, 2);
      const reply = JSON.stringify(model.calls.at(-1).messages.at(-1));
      assert(reply.includes('answer_to_pending_view') && reply.includes('review'));
      const recorded = rows('select content from cowork_messages where session_id=? and type=?', active().id, 'user');
      assert.equal(recorded.filter(row => row.content.includes('answer_to_pending_view')).length, 1);
      await client.getByText('确认交付 · 本地确认', { exact: true }).first().waitFor();
      assert(!(await client.locator('body').innerText()).includes('answer_to_pending_view'));
      await capture(client, 'answered-card');
    });
  }
  const enable = group => callTool('WB 加载 ' + group, 'lobster_enable_plugin_tools', { group });
  await step('A2 · OpenPencil 创建、渲染、撤销、重做、保存和历史重开', async () => {
    await enable('openpencil');
    const name = 'review.op';
    const file = path.join(profile.cwd, name);
    model.reply(name, { tool: 'openpencil_render', args: { path: name, editable: true, autoOpen: true } });
    await callTool('WB 生成设计', 'openpencil_new', { path: name, script: design }, 3);
    const client = native();
    const before = model.calls.length;
    await editCanvas(client, file);
    await until(() => rows('select count(*) as n from local_dsh_editor_links')[0].n, 'persisted editor receipt', 2500);
    await openFromHistory(client);
    const editor = client.getByRole('dialog', { name: /OpenPencil/ });
    await readyCanvas(editor);
    await capture(client, 'openpencil');
    await textButton(editor, '关闭').click();
    assert.equal(before, model.calls.length);
  });
  await step('A2 · Game Studio 创建、试玩与指令', async () => {
    await enable('game-studio');
    const client = native();
    await textButton(client, '打开预览面板').click();
    await waitForArtifact(page, client);
    await callTool('WB 创建项目', 'game_studio_create', {
      path: 'atelier', title: '星空小站', orientation: 'portrait', template: 'collector',
    });
    const before = model.calls.length;
    assert(fs.existsSync(path.join(profile.cwd, 'atelier', 'game.json')));
    await waitForPluginPanel(page, client);
    await client.getByText('星空小站', { exact: true }).first().waitFor();
    const frame = await until(async () => {
      for (const child of client.frames()) {
        if (child.parentFrame() && await child.locator('canvas').first().isVisible()) return child;
      }
    }, 'Game Studio playable canvas');
    await frame.locator('canvas').first().click();
    await client.keyboard.press('ArrowRight');
    await capture(client, 'game-studio');
    await client.getByRole('tab', { name: /游戏工坊/ }).getByRole('button', { name: '关闭' }).click();
    await input().fill('/game-st');
    await page.getByRole('option', { name: /^\/game-studio\b/ }).first().click();
    await send('/game-studio status {"project":"atelier"}');
    await until(async () => (await input().inputValue()) === '', 'command completion');
    assert.equal(model.calls.length, before);
  });
  await step('A2 / A5 · 从预览面板的游戏墙重开本地游戏并试玩', async () => {
    const before = model.calls.length;
    const client = native();
    const task = active();
    const draft = '继续修改游戏的操作提示';
    await input().fill(draft);
    const guide = await artifactUI.showGuide(page, client);
    await guide.getByRole('button', { name: /游戏工坊.*游戏墙/ }).click();
    await waitForPluginPanel(page, client);
    const game = textButton(client, '打开《星空小站》');
    await game.waitFor();
    await capture(client, 'artifact-games');
    await game.click();
    const gameFrame = await until(async () => {
      for (const child of client.frames()) {
        if (child.parentFrame() && await child.locator('canvas').first().isVisible()) return child;
      }
    }, 'play from the game wall');
    await gameFrame.locator('canvas').first().click();
    await gameFrame.locator('canvas').first().press('ArrowRight');
    await capture(client, 'artifact-replay');
    await artifactUI.showGuide(page, client);
    await artifactUI.collapse(page, client);
    await textButton(client, '打开预览面板').waitFor();
    assert.equal(await input().inputValue(), draft);
    assert.deepEqual(active(), task);
    assert.equal(model.calls.length, before);
    await input().fill('');
  });
}

async function verifyRestart({ desktop, profile, model, step, capture }) {
  const { page, native, rows, input } = desktop;
  const before = model.calls.length;
  await step('A2 / A8 · 冷启动后从同一历史恢复', async () => {
    const [session] = rows('select id,title from cowork_sessions');
    await page.getByText(session.title, { exact: true }).first().click();
    const client = await until(() => native(), 'restart workbench');
    client.setDefaultTimeout(12_000);
    await client.getByText('工作台测试完成', { exact: true }).first().waitFor();
    const transcript = page.locator('[data-workbench-transcript]');
    await until(() => transcript.evaluate(node => node.inert), 'workbench ownership');
    assert.equal(await transcript.getByText(title).count(), 0);
    if (profile.versions['@zseven-w/dsh-openpencil']) {
      await openFromHistory(client);
      const editor = client.getByRole('dialog', { name: /OpenPencil/ });
      await readyCanvas(editor);
      assert(fs.readFileSync(path.join(profile.cwd, 'review.op'), 'utf8').includes(saved));
      await capture(client, 'openpencil-restart');
      await textButton(editor, '关闭').click();
    }
    assert.equal(model.calls.length, before);
  });
  await step('A1 / A10 · 紧急停用后保留草稿、历史与绑定', async () => {
    const draft = '待审阅的本地草稿';
    await input().fill(draft);
    await setEmergencyDisabled(desktop, true);
    const transcript = page.locator('[data-workbench-transcript]');
    await until(() => transcript.evaluate(node => !node.inert && node.innerText.includes('工作台测试完成')), 'classic history');
    // The expanded card scenario can push the first turn beyond the
    // virtualized window. Scroll through the actual history to verify it.
    await transcript.evaluate(node => {
      for (const child of node.querySelectorAll('div')) {
        if (child.clientHeight > 100 && child.scrollHeight > child.clientHeight &&
          ['auto', 'scroll'].includes(getComputedStyle(child).overflowY)) child.scrollTop = 0;
      }
    });
    await transcript.getByText(title, { exact: true }).first().waitFor();
    assert.equal(await input().inputValue(), draft);
    await until(() => !native(), 'workbench release');
    assert.equal(rows('select count(*) as n from local_dsh_session_bindings')[0].n, 1);
    assert.equal(model.calls.length, before);
    await capture(page, 'fallback');
  });
}

module.exports = { activeGuest, design, editCanvas, verifyPlugins, verifyRestart, openFromHistory, readyCanvas, title };
