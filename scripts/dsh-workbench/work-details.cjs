const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TranscriptView } = require('../../dist-electron/shared/dshEngine/transcriptView.js');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

const title = '核对项目中的说明文件';
const { Compact, Standard, Detailed } = TranscriptView;
const labels = { [Compact]: '简洁', [Standard]: '标准', [Detailed]: '详细' };
const descriptions = {
  [Compact]: '只显示当前进度，完成后自动收起。',
  [Standard]: '逐条显示工作步骤，完成后自动收起。',
  [Detailed]: '逐条显示工作步骤，完成后保持展开。',
};

async function settings(page, expected, next, capture) {
  await button(page, '设置').first().click();
  await button(page, '通用').first().click();
  const select = page.locator('#work-details');
  assert.equal(await select.innerText(), labels[expected]);
  await page.getByText(descriptions[expected], { exact: true }).waitFor();
  if (next) {
    await select.click();
    const menu = page.locator('[role="listbox"][aria-labelledby="work-details"]');
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole('option').allInnerTexts(),
      Object.keys(labels).map(mode => labels[mode] + '\n' + descriptions[mode]));
    if (capture) {
      await menu.evaluate(node => Promise.all(node.parentElement.getAnimations().map(animation => animation.finished)));
      await capture(page, 'work-details');
    }
    await menu.getByRole('option', { name: labels[next], exact: true }).click();
    await until(async () => await select.innerText() === labels[next], 'work details saved');
    await page.getByText(descriptions[next], { exact: true }).waitFor();
  }
  await page.keyboard.press('Escape');
  await select.waitFor({ state: 'hidden' });
}

async function chat(desktop) {
  return await desktop.page.evaluate(() => window.electron.dshHost.nativeChat)
    ? desktop.page : waitMounted(desktop, title);
}

async function checkHistory(desktop, open) {
  const client = await chat(desktop);
  if (client !== desktop.page) {
    // DSH keeps the duration button, always open and disabled in Detailed.
    const control = client.locator('[data-turn-process][aria-expanded="' + open + '"]');
    await control.waitFor();
    assert.equal(await control.isDisabled(), open);
  }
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
        if (!window.workSteps || local?.inert) return;
        const mode = local?.querySelector('[data-work-step-status]')?.dataset.workStepStatus;
        if (mode && !window.workSteps.modes.includes(mode)) window.workSteps.modes.push(mode);
        if (local?.querySelector('.activity-indicator-dot')) window.workSteps.legacy = true;
        requestAnimationFrame(sample);
      };
      sample();
    });
    try {
      await desktop.send(title);
      const client = await chat(desktop);
      await until(() => model.calls.length >= 2, 'tool result');
      await client.getByText(/README\.md/).first().waitFor();
      const startup = await page.evaluate(() => {
        const snapshot = window.workSteps;
        delete window.workSteps;
        return snapshot;
      });
      assert.deepEqual(startup, { modes: [Standard], legacy: false });
      await capture(client, 'standard-live');
      await settings(page, Standard, Compact, capture);
      const compact = await chat(desktop);
      await compact.getByText(/README\.md/).first().waitFor({ state: 'hidden' });
      await capture(compact, 'compact-live');
      await settings(page, Compact, Standard);
      const standard = await chat(desktop);
      await standard.getByText(/README\.md/).first().waitFor();
    } finally {
      reply.resolve();
    }
    await until(() => currentTask(desktop, title)?.status === 'completed', 'completed turn');
    await capture(await checkHistory(desktop, false), 'standard-complete');
  });
  await step('切换三档，简洁和标准收起已完成的步骤，详细保持展开', async () => {
    for (const [before, after] of [[Standard, Compact], [Compact, Detailed]]) {
      await settings(page, before, after);
      await checkHistory(desktop, after === Detailed);
    }
    await capture(await chat(desktop), 'detailed');
  });
  await step('重启保留详细模式，切回标准不重复执行任务', async () => {
    const restarted = await relaunch(null, { reuseWorkingDirectory: true });
    await settings(restarted.page, Detailed);
    await session(restarted.page, title).first().click();
    await checkHistory(restarted, true);
    await settings(restarted.page, Detailed, Standard);
    await checkHistory(restarted, false);
    assert.equal(model.calls.length, 2);
  });
}

module.exports = { verifyWorkDetails };
