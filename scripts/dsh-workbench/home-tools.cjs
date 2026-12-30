'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { surface } = require('./artifact-ui.cjs');
const { createProfile, launch, until } = require('./desktop.cjs');
const { startModel } = require('./model.cjs');
const { button } = require('./sessions.cjs');

const capture = async (page, name) => {
  const dir = process.env.WORKBENCH_ARTIFACT_OUTPUT;
  if (dir) await page.screenshot({ path: path.join(dir, 'home-tools-' + name + '.png'), scale: 'css' });
};

async function run() {
  const model = await startModel();
  const profile = createProfile(model, process.env.WORKBENCH_PLUGIN_SOURCE, ['dsh-context']);
  const plugin = !!profile.versions['dsh-context'];
  const projected = process.env.LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE !== '1';
  let desktop;
  try {
    desktop = await launch(profile, model);
    const { page, rows } = desktop;
    const home = page.locator('[data-home-artifact-panel-toggle]');
    const guide = page.locator('[data-artifact-new-tab]');
    const tasks = () => rows('select id, title, status, cwd, claude_session_id from cowork_sessions');
    const context = button(guide.getByRole('group', { name: '插件', exact: true }), '上下文');
    await home.click();
    await button(guide, '新建终端').waitFor();
    if (plugin) await context.waitFor({ timeout: 25000 });
    await capture(page, 'guide');
    await button(guide, '选择 Shell').click();
    const shell = guide.getByRole('group', { name: '选择 Shell' }).locator('button[title]').first();
    await shell.waitFor({ timeout: 20000 });
    assert.equal(tasks().length, 0, 'browsing tools creates no history');
    const draft = 'WB 首条草稿';
    await page.keyboard.press('Escape');
    await desktop.input().fill(draft);
    if (projected) await button(guide, '新建终端').click();
    else {
      await button(guide, '选择 Shell').click();
      await shell.click();
    }
    const view = projected ? await surface(page, '[data-user-terminal]') : page;
    const terminal = view.locator('[data-user-terminal]');
    await terminal.locator('textarea').first().waitFor({ state: 'attached', timeout: 16000 });
    await until(async () => !await terminal.locator(':scope > [role="status"]').count()
      && (await terminal.innerText()).trim().length > 0, 'writable home terminal', 12000);
    const task = tasks()[0];
    assert.equal(tasks().length, 1);
    assert(task.claude_session_id);
    assert.equal(fs.realpathSync(task.cwd), fs.realpathSync(profile.cwd));
    await terminal.locator('.xterm-screen').first().click();
    await view.keyboard.type('echo ready42 > home-shell.txt');
    await view.keyboard.press('Enter');
    const file = path.join(profile.cwd, 'home-shell.txt');
    await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === 'ready42', 'shell cwd', 8000);
    await capture(view, 'terminal');
    const composer = page.locator('[data-workbench-composer] textarea:visible').first();
    await composer.waitFor();
    assert.equal(await composer.inputValue(), draft);
    assert.equal(model.calls.length, 0);
    assert.equal(rows('select id from cowork_messages').length, 0);
    console.log('Home shell accepted input, preserved the draft and did not start a turn');
    await composer.press('Enter');
    await until(() => model.calls.length && tasks()[0]?.status === 'completed', 'first turn in the prepared task', 65000);
    assert.equal(model.calls.length, 1);
    assert.equal(tasks().length, 1);
    assert.equal(tasks()[0].claude_session_id, task.claude_session_id);
    assert.equal(rows('select id from cowork_messages where session_id=? and type=? and content=?',
      task.id, 'user', draft).length, 1);
    await until(() => tasks()[0]?.title === draft, 'first message names the task', 6000);
    console.log('First turn reused the terminal session', tasks()[0].title);

    if (plugin) {
      await button(page.getByRole('tree'), '新建任务').last().click();
      await home.waitFor();
      if (!await guide.isVisible()) await home.click();
      await context.click();
      const client = await until(() => desktop.native(), 'DSH client');
      await client.getByText('系统提示词', { exact: true }).first().waitFor({ timeout: 20000 });
      await capture(client, 'plugin');
      assert.equal(model.calls.length, 1);
      assert.equal(tasks().length, 2);
      console.log('Opened the actual dsh-context plugin on a fresh task without a prompt');
    }
    const previous = tasks().map(item => item.id);
    await button(page.getByRole('tree'), '新建任务').last().click();
    await home.waitFor();
    await desktop.input().focus();
    await page.keyboard.press('Control+Backquote');
    // Inactive native views can keep their old xterm DOM. Verify the new
    // task's terminal by its own id, then check the selected tab in its dock.
    const next = await until(() => tasks().find(item => !previous.includes(item.id)), 'shortcut task');
    const tab = await until(async () => {
      const terminals = await page.evaluate(id => window.electron.terminal.list(id), next.id);
      if (!terminals.ok || !terminals.value.length) return;
      assert.equal(terminals.value.length, 1);
      return terminals.value[0];
    }, 'new task terminal', 18000);
    if (projected) {
      const client = await until(() => desktop.native(), 'shortcut DSH client');
      await client.locator('[data-sidebar-right-open] [aria-selected=true]').filter({ hasText: tab.title }).first()
        .waitFor({ timeout: 15000 });
    } else {
      await page.locator('[data-user-terminal] textarea').first().waitFor({ state: 'attached', timeout: 16000 });
    }
    assert.equal(tasks().length, previous.length + 1);
    assert.equal(model.calls.length, 1);
    console.log('Home keyboard shortcut opened a single terminal before the first turn');
    assert.deepEqual(desktop.errors, []);
  } catch (error) {
    for (const [index, view] of (desktop?.pages() || []).entries()) {
      await capture(view, 'failure-' + index).catch(() => {});
    }
    throw error;
  } finally {
    if (desktop) await desktop.shutdown();
    model.close();
    fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { run };
