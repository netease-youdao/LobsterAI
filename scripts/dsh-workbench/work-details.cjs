const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

const title = '核对项目中的说明文件';
const labels = { compact: '简洁', standard: '标准', detailed: '详细', verbose: '完全展开' };

async function settings(page, expected, next) {
  await button(page, '设置').first().click();
  await button(page, '通用').first().click();
  const select = page.locator('#work-details');
  assert.equal(await select.innerText(), labels[expected]);
  if (next) {
    await select.click();
    await page.getByRole('option', { name: labels[next], exact: true }).click();
    await until(async () => await select.innerText() === labels[next], 'work details saved');
  }
  await page.keyboard.press('Escape');
  await select.waitFor({ state: 'hidden' });
}

async function checkHistory(desktop, open) {
  const client = await waitMounted(desktop, title);
  // Verbose keeps the duration button, always open and disabled.
  const control = client.locator('[data-turn-process][aria-expanded="' + open + '"]');
  await control.waitFor();
  assert.equal(await control.isDisabled(), open);
  await client.getByText('已经核对，说明文件共有一行。').first().waitFor();
  await client.getByText(/README\.md/).first().waitFor({ state: open ? 'visible' : 'hidden' });
  return client;
}

async function verifyWorkDetails({ desktop, profile, model, capture, step }, relaunch) {
  const { page } = desktop;
  const file = path.join(profile.cwd, 'README.md');
  fs.writeFileSync(file, '测试项目说明。');
  const reply = Promise.withResolvers();
  model.reply(() => true, { tool: 'read', args: { file_path: file } });
  model.reply(() => true, { text: '已经核对，说明文件共有一行。', split: 0, resume: reply.promise });
  await step('启动后首发沿用标准步骤，交接时不显示旧状态行', async () => {
    await page.evaluate(() => {
      window.workSteps = { modes: [], legacy: false };
      const sample = () => {
        const local = document.querySelector('[data-workbench-transcript]');
        if (local?.inert) return;
        const mode = local?.querySelector('[data-work-step-status]')?.dataset.workStepStatus;
        if (mode && !window.workSteps.modes.includes(mode)) window.workSteps.modes.push(mode);
        if (local?.querySelector('.activity-indicator-dot')) window.workSteps.legacy = true;
        requestAnimationFrame(sample);
      };
      sample();
    });
    try {
      await desktop.send(title);
      const client = await waitMounted(desktop, title);
      await until(() => model.calls.length >= 2, 'tool result');
      await client.getByText(/已读取文件/).first().waitFor();
      assert.deepEqual(await page.evaluate(() => window.workSteps), { modes: ['standard'], legacy: false });
      await capture(client, 'standard-live');
    } finally {
      reply.resolve();
    }
    await until(() => currentTask(desktop, title)?.status === 'completed', 'completed turn');
    await checkHistory(desktop, false);
  });
  await step('通用设置切换四档，已完成的原生步骤同步展开和折叠', async () => {
    for (const [before, after] of [['standard', 'compact'], ['compact', 'detailed'], ['detailed', 'verbose']]) {
      await settings(page, before, after);
      await checkHistory(desktop, after === 'verbose');
    }
    await capture(desktop.native(), 'verbose');
  });
  await step('重启保留完全展开，切回标准不重复执行任务', async () => {
    const restarted = await relaunch(null, { reuseWorkingDirectory: true });
    await settings(restarted.page, 'verbose');
    await session(restarted.page, title).first().click();
    await checkHistory(restarted, true);
    await settings(restarted.page, 'verbose', 'standard');
    await checkHistory(restarted, false);
    assert.equal(model.calls.length, 2);
  });
}

module.exports = { verifyWorkDetails };
