'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { guide, surface, toggle } = require('./artifact-ui.cjs');
const { createProfile, launch, until } = require('./desktop.cjs');
const { startModel } = require('./model.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

const output = process.env.WORKBENCH_ARTIFACT_OUTPUT;
const labels = ['新建文档', '新建演示文稿', '文件', '浏览器', '新建终端'];
const capture = async (page, name) => {
  if (output) await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
};

async function positions(page) {
  const result = [];
  for (const label of labels) {
    const item = button(page, label);
    await item.waitFor();
    const { x, y, width, height } = await item.boundingBox();
    result.push([x, y, width, height].map(Math.round));
  }
  assert(result[4][1] > result[3][1], 'terminal is directly below the four common cards');
  return result;
}

async function run() {
  const model = await startModel();
  const profile = createProfile(model, process.env.WORKBENCH_PLUGIN_SOURCE, ['dsh-context']);
  const plain = 'WB 普通目录';
  const git = 'WB 代码目录';
  const hasPlugin = Boolean(profile.versions['dsh-context']);
  let desktop;
  const open = async (title, create = false) => {
    const { page } = desktop;
    if (create) {
      await desktop.send(title);
      await until(() => currentTask(desktop, title)?.status === 'completed', title, 80000);
      assert.equal(fs.realpathSync(currentTask(desktop, title).cwd), fs.realpathSync(profile.cwd));
    } else {
      await session(page, title).first().click();
    }
    const client = await waitMounted(desktop, title);
    if (!await toggle(client).isVisible()) await button(client, '打开预览面板').first().click();
    const view = await guide(page, client);
    view.setDefaultTimeout(12000);
    await view.getByText(path.basename(currentTask(desktop, title).cwd), { exact: true }).first().waitFor();
    return view;
  };
  const pin = async (view, name) => {
    await button(view, '更多工具').click();
    if (name === '新建笔记') await capture(view, 'more');
    await button(view, '固定「' + name + '」到新标签页').click();
    await button(view, '取消固定「' + name + '」').waitFor();
    assert.equal(await button(view, name).count(), 1);
  };
  try {
    desktop = await launch(profile, model);
    const first = await open(plain, true);
    if (hasPlugin) await button(first, '取消固定「上下文」').click();
    await pin(first, '新建笔记');
    await button(first, '更多工具').click();
    assert.equal(await button(first, '新建笔记').count(), 1);
    assert.equal(await button(first, '新建终端').count(), 1);
    await first.keyboard.press('Escape');
    const plainPositions = await positions(first);
    assert.equal(await first.getByText(/^[0-9]+ 项变更$/).count(), 0);
    await capture(first, 'plain');
    console.log('Plain folder and pin actions', plainPositions);
    assert.deepEqual(desktop.errors, []);
    await desktop.shutdown();
    desktop = undefined;

    const repo = path.join(profile.dir, 'repo');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'guide-main'], { cwd: repo });
    desktop = await launch(profile, model);
    const { page } = desktop;
    const home = page.locator('[data-home-artifact-panel-toggle]');
    await home.click();
    await button(page, '取消固定「新建笔记」').waitFor();
    await button(page, '新建终端').waitFor();
    if (hasPlugin) {
      await button(page, '更多工具').click();
      await button(page, '固定「上下文」到新标签页').waitFor();
      await page.keyboard.press('Escape');
    }
    await home.click();
    // The active agent remembers its own folder. Exercise the real picker
    // action, replacing only the OS dialog in this disposable process.
    await desktop.app.evaluate(({ dialog }, folder) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original;
        return { canceled: false, filePaths: [folder] };
      };
    }, repo);
    await page.getByRole('button', { name: /^工作目录.*project/ }).first().click();
    await button(page, '添加文件夹').click();
    await page.getByRole('button', { name: /^工作目录.*repo/ }).first().waitFor();
    profile.cwd = repo;
    const second = await open(git, true);
    await button(second, '取消固定「新建笔记」').waitFor();
    await button(second, '0 项变更').waitFor();
    const branch = second.getByText('· guide-main', { exact: true });
    await branch.waitFor();
    assert(await branch.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'short branch fits in the footer');
    if (hasPlugin) assert.equal(await button(second, '上下文').count(), 0);
    assert.deepEqual(await positions(second), plainPositions);
    await capture(second, 'clean');
    console.log('Restart restored pins and clean Git layout');

    fs.writeFileSync(path.join(profile.cwd, 'check.md'), 'guide-diff-test\n');
    const back = await open(plain);
    assert.equal(await back.getByText(/^[0-9]+ 项变更$/).count(), 0);
    assert.deepEqual(await positions(back), plainPositions);
    const changed = await open(git);
    await button(changed, '1 项变更').waitFor();
    assert.deepEqual(await positions(changed), plainPositions);
    await capture(changed, 'changed');
    if (hasPlugin) {
      await pin(changed, '上下文');
      const plugin = button(changed.getByRole('group', { name: '插件', exact: true }), '上下文');
      await plugin.waitFor();
      const note = button(changed, '新建笔记');
      assert.equal((await plugin.boundingBox()).y, (await note.boundingBox()).y);
      await capture(changed, 'pins');
    }
    await button(changed, '取消固定「新建笔记」').click();
    await button(changed, '新建笔记').waitFor({ state: 'hidden' });
    await button(changed, '更多工具').click();
    await button(changed, '新建笔记').waitFor();
    await changed.keyboard.press('Escape');
    await capture(changed, 'repo');
    await button(changed, '1 项变更').click();
    const review = await surface(desktop.page, '[data-workspace-diff]');
    await review.locator('[data-workspace-diff]').getByText('guide-diff-test', { exact: false }).first().waitFor();
    await capture(review, 'diff');
    assert.deepEqual(desktop.errors, []);
    console.log('Git → plain → Git kept all five positions. The review opened the expected file.');
  } catch (error) {
    for (const [index, view] of (desktop?.pages() ?? []).entries()) {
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
