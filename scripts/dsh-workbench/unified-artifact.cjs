'use strict';

// Run with the development Vite server and compiled main process. The SQLite
// profile, workspace and model are disposable. WORKBENCH_PLUGIN_SOURCE can
// provide installed dsh-context code for the native plugin case.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const { createProfile, launch, until } = require('./desktop.cjs');
const { startModel } = require('./model.cjs');
const { readPart } = require('./office.cjs');
const { setTitle } = require('./office-live.cjs');
const { button, session, waitMounted, currentTask } = require('./sessions.cjs');

const output = process.env.WORKBENCH_ARTIFACT_OUTPUT;
const screen = async (page, name) => {
  if (output) await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', timeout: 5000 });
};
const editable = '[contenteditable=true]:visible,textarea:visible';
const labels = ['新建文档', '新建演示文稿', '文件', '浏览器'];
const parts = { docx: 'word/document.xml', pptx: 'ppt/slides/slide1.xml', xlsx: 'xl/worksheets/sheet1.xml' };
const guideSelector = '[data-artifact-new-tab]';
const step = msg => console.log('[unified-artifact]', msg);

async function verifyGuide(page, name) {
  const guide = page.locator(guideSelector);
  await guide.waitFor();
  for (const label of labels) await button(guide, label).first().waitFor();
  assert.ok(await guide.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'guide fits the sidebar');
  await screen(page, name);
  return guide;
}

async function choose(guide, label) {
  const action = button(guide, label).first();
  if (!await action.isVisible()) await button(guide, '更多工具').click();
  await guide.getByText(label, { exact: true }).first().click();
}

async function write(editor, ext, file) {
  const value = '本地核对42';
  if (ext === 'docx') {
    await editor.locator('.docx-pages').first().click({ position: { x: 90, y: 64 } });
    await editor.keyboard.insertText(value);
  } else if (ext === 'pptx') {
    await setTitle(editor, value);
  } else if (ext === 'xlsx') {
    const grid = editor.locator('canvas:visible').last();
    await grid.waitFor();
    await delay(750);
    await grid.dblclick({ position: { x: 70, y: 30 } });
    await editor.keyboard.insertText(value);
    await editor.keyboard.press('Enter');
    await delay(120); // commit the cell before the document save shortcut
  } else {
    await editor.locator(editable).last().click();
    await editor.keyboard.insertText(value);
  }
  await editor.keyboard.press('ControlOrMeta+s');
  await until(() => (ext === 'md' ? fs.readFileSync(file, 'utf8') : readPart(file, parts[ext])).includes(value),
    'saved ' + ext, 12000);
  step('Saved and read back ' + ext);
}

async function run() {
  const model = await startModel();
  model.resources.set('/test-page', { probe: '正文42' });
  const profile = createProfile(model, process.env.WORKBENCH_PLUGIN_SOURCE, ['dsh-context']);
  const list = () => fs.readdirSync(profile.cwd);
  const created = ext => list().filter(name => name.startsWith('未命名') && name.endsWith('.' + ext));
  fs.writeFileSync(path.join(profile.cwd, 'fixture-one.md'), '# Fixture One\n');
  let desktop;
  try {
    desktop = await launch(profile, model);
    const { page, app, pages, errors } = desktop;
    page.setDefaultTimeout(25000);
    const title = 'WB 统一预览';
    const home = page.locator('[data-home-artifact-panel-toggle]');
    const views = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().flatMap(window =>
      window.contentView.children.filter(v => v.getVisible() && v.webContents?.getURL().includes('artifact-surface.html'))
        .map(v => v.getBounds())));
    const surface = (selector, name = 'artifact-surface.html') => until(async () => {
      for (const p of pages().filter(p => p.url().includes('/' + name))) {
        if (await p.locator(selector).first().isVisible().catch(() => false)) {
          p.setDefaultTimeout(10000);
          return p;
        }
      }
    }, 'surface ' + selector, 20000);
    await home.click();
    await choose(await verifyGuide(page, 'home'), '文件');
    await page.getByText('fixture-one.md', { exact: true }).first().waitFor({timeout: 25000});
    await button(page, '添加标签页').first().click();
    await choose(await verifyGuide(page, 'home-note'), '新建笔记');
    const note = await until(() => created('md')[0], 'home note');
    await page.locator('[data-artifact-tab-body]').locator(editable).first().waitFor({ timeout: 30000 });
    await write(page, 'md', path.join(profile.cwd, note));
    const panelWidth = () => page.locator('[data-artifact-tab-body]').first().evaluate(el => el.clientWidth);
    const homeWidth = await panelWidth();
    const composer = page.locator(editable).first();
    await composer.fill(title);
    await composer.press('Enter');
    await until(() => currentTask(desktop, title)?.status === 'completed', 'completed', 80000);
    assert.equal(fs.realpathSync(currentTask(desktop, title).cwd), fs.realpathSync(profile.cwd));
    let client = await waitMounted(desktop, title);
    const handed = await surface('[data-artifact-tab-body] [contenteditable=true]');
    await handed.getByText('本地核对42', { exact: false }).first().waitFor();
    assert.deepEqual(created('md'), [note]);
    await client.locator('.lob-rs-title-text').filter({ hasText: '文件' }).first().waitFor({ timeout: 6000 });
    assert.equal(await page.locator('[data-artifact-tab-body]').count(), 0);
    await until(async () => (await views()).length === 1, 'one visible host');
    await until(async () => {
      const [view] = await views();
      const padding = await page.locator('[data-workbench-composer]').first().evaluate(el => parseFloat(getComputedStyle(el).paddingRight));
      return view && Math.abs(view.width - padding) <= 12;
    }, 'composer aligned with the conversation', 6000);
    step('Home note handed to the first message without duplication');
    const widthMatches = async width => Math.abs((await views())[0]?.width - width) < 8;
    await until(() => widthMatches(homeWidth), 'same width as the home editor (' + homeWidth + ')', 8000);
    const handle = await client.locator('[data-side="rightbar"]').boundingBox();
    assert.ok(handle);
    const x = handle.x + handle.width / 2;
    await client.mouse.move(x, 130);
    await client.mouse.down();
    await client.mouse.move(x + 46, 130, { steps: 6 });
    await client.mouse.up();
    const resized = homeWidth - 46;
    await until(() => widthMatches(resized), 'dragging the native divider', 8000);
    await until(async () => {
      const padding = await page.locator('[data-workbench-composer]').first().evaluate(el => parseFloat(getComputedStyle(el).paddingRight));
      return Math.abs(padding - resized) < 8;
    }, 'composer tracks the resized sidebar', 4000);
    step('Matched the home editor width and resized the sidebar, ' + homeWidth + ' to ' + resized + ' px');
    const newGuide = async () => {
      await button(client, '新标签页').first().click();
      const guest = await surface(guideSelector);
      return verifyGuide(guest, 'guide');
    };
    await screen(client, 'handoff');
    await button(page.getByRole('tree'), '新建任务').last().click();
    await home.waitFor();
    await until(async () => !(await views()).length, 'hidden when leaving the task');
    await home.click();
    await page.locator(guideSelector).waitFor();
    await until(async () => Math.abs(await panelWidth() - resized) < 8, 'home restores the dragged width', 5000);
    await home.click();
    await session(page, title).first().click();
    client = await waitMounted(desktop, title);
    await until(async () => (await views()).length === 1, 'restored panel');
    await (await surface('[contenteditable=true]')).getByText('本地核对42', { exact: false }).first().waitFor();
    await until(() => widthMatches(resized), 'history restores the dragged width', 6000);
    step('History restored the note, width and visibility');
    const cases = [
      ['新建文档', 'docx', '.docx-pages'],
      ['新建演示文稿', 'pptx', '[role=listbox][aria-label="幻灯片列表"]'],
      ['新建表格', 'xlsx', '[role=tab]:has-text("Sheet1")'],
      ['新建笔记', 'md', '[contenteditable=true]'],
    ];
    for (const [label, ext, selector] of cases) {
      await choose(await newGuide(), label);
      const name = await until(() => created(ext).find(filename => filename !== note), 'created ' + ext);
      const editor = await surface(selector, ext === 'docx' ? 'word-panel.html' : 'artifact-surface.html');
      await until(async () => !await client.getByText('开始', { exact: true }).count(), 'guide replaced');
      await write(editor, ext, path.join(profile.cwd, name));
      await screen(editor, 'editor-' + ext);
    }
    const searchGuide = await newGuide();
    const query = searchGuide.locator('input').first();
    await query.fill(note);
    await searchGuide.getByRole('button').filter({ hasText: '本会话' }).filter({ hasText: note }).first().waitFor();
    assert.equal(await client.evaluate(dir => document.body.innerHTML.includes(dir), profile.cwd), false);
    await query.fill('');
    await choose(searchGuide, '文件');
    const files = await surface('text="fixture-one.md"');
    await until(async () => !await client.getByText('开始', { exact: true }).count(), 'guide replaced by existing tab', 4000);
    await files.getByText('fixture-one.md', { exact: true }).first().click();
    await surface('text="Fixture One"');
    step('Workspace tree opened the selected file');
    await choose(await newGuide(), '浏览器');
    const browser = await surface('[data-artifact-surface="lobster-browser"]');
    const address = browser.locator('input').first();
    await address.fill(model.url + '/test-page');
    await address.press('Enter');
    await until(() => app.evaluate(async ({ webContents }) => {
      const webview = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL().endsWith('/test-page'));
      return webview && await webview.executeJavaScript('document.body.innerText.includes("正文42")');
    }), 'browser response', 12000);
    await screen(browser, 'browser');
    step('Browser navigated and rendered the local response');
    await choose(await newGuide(), '侧边聊天');
    const chat = await surface('[data-artifact-surface="lobster-sidechat"]');
    await chat.locator('[data-artifact-surface="lobster-sidechat"] textarea:visible').first().fill('草稿保留');
    await delay(350);
    await screen(chat, 'chat');
    await screen(client, 'tabs');
    assert.equal(await page.locator('[data-artifact-tab-body]').count(), 0);
    assert.equal(await client.locator('[data-sidebar-right-open]').count(), 1);
    step('Side chat in a single DSH sidebar');
    const totalHosts = await app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().filter(w => w.getURL().includes('artifact-surface.html')).length);
    assert.equal(totalHosts, 1, 'one host before splitting');
    await button(client, '全屏').first().click();
    await until(async () => (await views())[0]?.width > 730, 'full-width panel');
    const composerArea = page.locator('[data-workbench-composer]').first();
    await composerArea.waitFor({ state: 'hidden' });
    const toggleInput = client.locator('[data-lob-toggle-input]');
    await toggleInput.first().click({ timeout: 4500 });
    await composerArea.waitFor({ state: 'visible' });
    const beforeSend = model.calls.length;
    const followup = '全屏中继续对话42';
    const input = composerArea.locator(editable).first();
    await input.click();
    await input.fill(followup);
    await input.press('Enter');
    await until(() => model.calls.length > beforeSend && currentTask(desktop, title)?.status === 'completed',
      'fullscreen follow-up completed', 30000);
    assert.equal(model.calls.length, beforeSend + 1);
    assert(JSON.stringify(model.calls[beforeSend].messages).includes(followup));
    assert.equal(desktop.rows('select id from cowork_messages where session_id=? and type=? and content=?',
      currentTask(desktop, title).id, 'user', followup).length, 1);
    if (await composerArea.isVisible()) await toggleInput.first().click();
    await composerArea.waitFor({ state: 'hidden' });
    step('Sent a follow-up from the fullscreen composer without losing the side chat draft');
    await button(client, '分栏').first().click();
    const split = await until(async () => {
      const pair = (await views()).sort((a, b) => a.x - b.x);
      if (pair.length === 2 && pair[0].x + pair[0].width < pair[1].x && pair.every(v => v.height > 580)) return pair;
    }, 'two independent split surfaces', 12000);
    step('Split bounds ' + JSON.stringify(split));
    const right = await surface(guideSelector);
    let rightGuide = await verifyGuide(right, 'split-guide');
    const left = await surface('[data-artifact-surface="lobster-sidechat"]');
    await screen(left, 'split-chat');
    const draft = left.locator('[data-artifact-surface="lobster-sidechat"] textarea:visible').first();
    await until(async () => await draft.inputValue() === '草稿保留', 'visible draft retained in split', 5000);
    await button(page.getByRole('tree'), '新建任务').last().click();
    await home.waitFor();
    await until(async () => !(await views()).length, 'both panes hidden on Home');
    await session(page, title).first().click();
    client = await waitMounted(desktop, title);
    await until(async () => (await views()).length === 2, 'restore both panes from history');
    const back = await surface('[data-artifact-surface="lobster-sidechat"]');
    const savedDraft = back.locator('[data-artifact-surface="lobster-sidechat"] textarea:visible').first();
    await until(async () => await savedDraft.inputValue() === '草稿保留', 'preserved split draft', 5000);
    rightGuide = await verifyGuide(await surface(guideSelector), 'split-restored');
    step('Restored both panes and side chat draft from history');
    if (process.env.WORKBENCH_PLUGIN_SOURCE) {
      await button(rightGuide, '上下文').first().click();
      await until(async () => (await views()).length === 1 && !await client.getByText('开始', { exact: true }).count(),
        'context plugin replaced the guide', 10000);
      await screen(client, 'plugin');
      step('Native plugin and desktop tab share the split layout');
    }
    const noteTitle = client.locator('.lob-rs-title-text').filter({ hasText: note }).first();
    await noteTitle.click({ button: 'right' });
    await delay(350);
    await client.getByText('关闭其他标签页', { exact: true }).first().waitFor();
    await until(async () => {
      const visible = await views();
      return visible.length === (process.env.WORKBENCH_PLUGIN_SOURCE ? 0 : 1);
    }, 'native view hidden under menu', 4000);
    step('Context menu took precedence over the projected editor');
    await screen(client, 'menu');
    await client.keyboard.press('Escape');
    await noteTitle.click();
    const documentPage = await surface('[contenteditable=true]');
    await documentPage.getByText('本地核对42', { exact: false }).first().waitFor();
    const tabElement = noteTitle.locator('xpath=ancestor::*[.//button][1]');
    const closeNote = button(tabElement, '关闭').first();
    await closeNote.waitFor({ state: 'attached' });
    // Stub only the native three-choice dialog, keeping IPC, editor writes
    // and DSH's synchronous close handler in the actual application.
    await app.evaluate(({ dialog }) => {
      const original = dialog.showMessageBox;
      dialog.decisions = [];
      dialog.showMessageBox = async (...args) => {
        const options = args.at(-1);
        if (options.type !== 'warning' || options.buttons?.length !== 3) return original(...args);
        const response = [2, 0, 1][dialog.decisions.length] ?? 2;
        if (response === 1) await new Promise(resolve => setTimeout(resolve, 1200));
        dialog.decisions.push(response);
        return { response, checkboxChecked: false };
      };
    });
    const editNote = async (marker, editor = documentPage, close = closeNote) => {
      await editor.locator(editable).first().click();
      await editor.keyboard.insertText(marker);
      await client.locator('.lob-rs-dirty').first().waitFor({ timeout: 3000 });
      if (close === noteTitle) await close.click({ button: 'middle' });
      else await close.evaluate(node => node.click());
    };
    await editNote('保留草稿', documentPage, noteTitle);
    await until(() => app.evaluate(({ dialog }) => dialog.decisions.length === 1), 'cancel dialog', 4000);
    await noteTitle.waitFor();
    await documentPage.getByText('保留草稿', { exact: false }).first().waitFor();
    await editNote('确认保存');
    await until(() => app.evaluate(({ dialog }) => dialog.decisions.length === 2), 'save dialog', 4000);
    await until(async () => !await noteTitle.count(), 'confirmed note closed', 6000);
    const saved = fs.readFileSync(path.join(profile.cwd, note), 'utf8');
    assert.ok(saved.includes('确认保存'));
    step('Dirty tab close cancelled, then confirmed and saved');
    const fixtureTitle = client.locator('.lob-rs-title-text').filter({ hasText: 'fixture-one.md' }).first();
    await fixtureTitle.click();
    const fixture = await surface('text="Fixture One"');
    const fixtureClose = button(fixtureTitle.locator('xpath=ancestor::*[.//button][1]'), '关闭').first();
    await editNote('等待后放弃', fixture, fixtureClose);
    await until(async () => !await fixtureTitle.count(), 'discarded fixture closed', 9000);
    assert.deepEqual(await app.evaluate(({ dialog }) => dialog.decisions), [2, 0, 1]);
    assert.equal(fs.readFileSync(path.join(profile.cwd, 'fixture-one.md'), 'utf8'), '# Fixture One\n');
    step('Delayed discard preserved original file past the autosave delay');

    // Close the group to the right of the preceding tab. Even in a bulk
    // command the unsaved editor must ask for confirmation and survive Cancel.
    const priorNotes = new Set(created('md'));
    await choose(await newGuide(), '新建笔记');
    const bulkName = await until(() => created('md').find(name => !priorNotes.has(name)), 'bulk close note');
    const bulk = client.locator('.lob-rs-title-text').filter({ hasText: bulkName }).first();
    await bulk.waitFor({ state: 'visible' });
    const editor = await surface(editable);
    const menuTarget = client.locator('.lob-rs-title-text').filter({ hasText: /\.xlsx$/ }).first();
    await menuTarget.waitFor({ state: 'visible' });
    await editor.locator(editable).first().click();
    await editor.keyboard.insertText('批量关闭仍保留');
    await client.locator('.lob-rs-dirty').first().waitFor({ timeout: 3000 });
    await menuTarget.click({ button: 'right' });
    await client.getByText('关闭右侧标签页', { exact: true }).first().click();
    await until(() => app.evaluate(({ dialog }) => dialog.decisions.length === 4), 'bulk close dialog', 4000);
    assert.deepEqual(await app.evaluate(({ dialog }) => dialog.decisions), [2, 0, 1, 2]);
    await bulk.click();
    await surface('text=批量关闭仍保留');
    step('Cancelling a bulk close retained the dirty note');
    assert.deepEqual(errors, []);
  } catch (error) {
    if (desktop) {
      for (const [i, p] of desktop.pages().entries()) await screen(p, 'failure-' + i).catch(() => {});
      console.error('Renderer errors', desktop.errors);
    }
    throw error;
  } finally {
    if (desktop) await desktop.shutdown();
    model.close();
    fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function verifyTerminal(guide, client, cwd, page, sessionId) {
  await button(guide, '选择 Shell').first().click();
  await guide.getByRole('group', { name: '选择 Shell' }).locator('button[title]').first().waitFor();
  await guide.keyboard.press('Escape');
  const terminal = guide.locator('[data-user-terminal]');
  const status = terminal.locator(':scope > [role="status"]');
  const start = async (source, waitForPrompt = true) => {
    await button(source, '新建终端').first().click();
    await terminal.locator('textarea').first().waitFor({ state: 'attached', timeout: 16000 });
    await status.waitFor({ state: 'detached', timeout: 16000 });
    // A local shell may still be reading its startup files after the PTY attaches.
    if (waitForPrompt) await until(async () => (await terminal.innerText()).trim().length > 0, 'shell prompt', 12000);
    await terminal.locator('.xterm-screen').first().click();
  };
  const enter = async command => {
    await guide.keyboard.type(command);
    await guide.keyboard.press('Enter');
  };
  const close = guide === page
    ? button(guide.locator('[data-artifact-preview-active]'), '关闭标签页')
    : client.locator('[data-sidebar-right-open] [aria-selected=true] [data-dockkit-tab-close]');
  const closeActive = async remaining => {
    await close.click();
    await until(async () => {
      const result = await page.evaluate(s => window.electron.terminal.list(s), sessionId);
      return result.ok && result.value.length === remaining;
    }, 'terminal cleanup without confirmation', 12000);
  };
  // Closing the only tab while the shell is starting must not reopen its stale view.
  await start(guide, false);
  await closeActive(0);
  await button(client, '打开预览面板').first().click({ timeout: 8000 });
  step('Closed the only terminal during startup and reopened the guide');
  await start(guide);
  await screen(guide, 'terminal-running');
  const file = path.join(cwd, 'terminal-probe.txt');
  await enter('echo terminal42 > terminal-probe.txt');
  await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === 'terminal42',
    'terminal input reaches this workspace', 8000);
  await until(() => terminal.innerText().then(value => value.includes('terminal42')), 'terminal output', 5000);
  assert.equal(await status.count(), 0, 'a writable terminal has no permanent status bar');
  await enter('exit 7');
  const exited = status.getByText('进程已退出（7）', { exact: true });
  await exited.waitFor({ timeout: 8000 });
  await screen(guide, 'terminal-exited');
  step('Terminal accepts input without a footer and shows the exit code after exit');

  // Keep the exited tab to verify the correct neighbor survives a busy close.
  await start(status);
  const marker = path.join(cwd, 'terminal.pid');
  fs.writeFileSync(path.join(cwd, 'foreground.cjs'),
    "require('node:fs').writeFileSync('terminal.pid', String(process.pid)); setTimeout(() => {}, 60000);");
  await enter('node foreground.cjs');
  const pid = await until(() => fs.existsSync(marker) && Number(fs.readFileSync(marker, 'utf8')), 'foreground PID', 8000);
  process.kill(pid, 0);
  await closeActive(1);
  await exited.waitFor({ timeout: 8000 });
  await until(() => {
    try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  }, 'DSH terminates the foreground process', 8000);
  step('Busy tab closed directly and the foreground process ended');
}

// Start with an existing conversation that has never opened a desktop tab.
// Can also be run with LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE=1.
async function runHistory() {
  const model = await startModel();
  const profile = createProfile(model);
  const emergency = process.env.LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE === '1';
  const title = 'WB 打开历史';
  let desktop;
  try {
    desktop = await launch(profile, model);
    const { page, pages, send } = desktop;
    await send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', 'complete', 80000);
    await waitMounted(desktop, title);
    await button(page.getByRole('tree'), '新建任务').last().click();
    await page.locator('[data-home-artifact-panel-toggle]').waitFor({ timeout: 20000 });
    await session(page, title).first().click();
    const client = await waitMounted(desktop, title);
    await button(client, '打开预览面板').first().click({ timeout: 15000 });
    const guide = emergency ? page : await until(
      () => pages().find(p => p.url().includes('/artifact-surface.html')), 'guide', 25000,
    );
    await verifyGuide(guide, emergency ? 'fallback-guide' : 'history-guide');
    step('History opened without any prior artifact tabs');
    assert.equal(await page.locator('[data-artifact-tab-body]').count(), emergency ? 1 : 0);
    await verifyTerminal(guide, client, profile.cwd, page, currentTask(desktop, title).id).catch(async error => {
      await screen(client, 'terminal-failure-client').catch(() => {});
      await screen(guide, 'terminal-failure').catch(() => {});
      throw error;
    });
    if (emergency) {
      await button(page, '添加标签页').first().click();
      await button(guide, '更多工具').first().click();
      await button(guide, '新建笔记').first().click();
      await guide.locator('[data-artifact-tab-body] [contenteditable=true]').first().waitFor({ timeout: 25000 });
      assert.equal(fs.readdirSync(profile.cwd).filter(file => file.endsWith('.md')).length, 1);
      step('Shared markdown editor opens with projection disabled');
    } else {
      await button(client, '新标签页').first().click();
      await guide.locator('[data-artifact-new-tab]').waitFor();
      model.resources.set('/home-test', { message: 'URL文档测试' });
      const search = guide.locator('input').first();
      await search.fill(model.url + '/home-test');
      await search.press('Enter');
      await until(() => desktop.app.evaluate(async ({ webContents }) => {
        const w = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL().endsWith('/home-test'));
        return w && w.executeJavaScript('document.body.innerText.includes("URL文档测试")');
      }), 'URL preview', 15000);
      step('Omnibar navigated to a local web page');
    }
    assert.deepEqual(desktop.errors, []);
  } finally {
    if (desktop) await desktop.shutdown();
    model.close();
    fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { run, runHistory };
