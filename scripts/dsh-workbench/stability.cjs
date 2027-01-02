const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./desktop.cjs');
const { button, compose, currentTask, session, waitMounted, transcript } = require('./sessions.cjs');

const title = 'WB-恢复检查';
const draft = '下周会议的第二版提纲';
const first = '请核对本地记录';
const second = '恢复后这条回复只出现一次';

// Restrict failure injection to the visible preview in this disposable
// Electron instance. Reject shared processes and unrelated guest windows.
async function crashPreview(desktop, profile) {
  const { app, page, native, errors } = desktop;
  const dataDir = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(fs.realpathSync(dataDir), fs.realpathSync(profile.dir));
  const client = native();
  assert(client);
  assert.equal(await client.evaluate(() => typeof window.lobsterWorkbenchPreview?.canOpen), 'function');
  assert.deepEqual(errors, []);
  const crashed = await app.evaluate(({ app, BrowserWindow, webContents }, target) => {
    if (app.getPath('userData') !== target.profile) return 'profile';
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === target.main);
    const view = owner?.contentView.children.find(child =>
      child.getVisible() && child.webContents?.getURL() === target.child);
    const wc = view?.webContents;
    if (!wc || wc.isDestroyed()) return 'view';
    if (wc.session.isPersistent() || wc.session === owner.webContents.session) return 'partition';
    const pid = wc.getOSProcessId();
    if (!pid || webContents.getAllWebContents().some(item => item !== wc && item.getOSProcessId() === pid)) return 'shared process';
    wc.forcefullyCrashRenderer();
    return true;
  }, { profile: dataDir, main: page.url(), child: client.url() });
  assert.equal(crashed, true, 'Missing an isolated child process: ' + crashed);
  await until(() => client.isClosed(), 'disposal of crashed child', 10_000);
  // Chromium may close the target before notifying Playwright about its crash.
  if (errors[0] === 'Renderer exited') errors.shift();
  assert.deepEqual(errors, []);
  await page.getByText('工作台加载失败，已保留当前对话。').waitFor();
  assert.equal(await transcript(page).evaluate(n => n.inert), false);
  assert(!page.isClosed());
}

async function verifyStability({ desktop, profile, model, step, capture }) {
  const { app, page, input, send, rows } = desktop;
  const events = [];
  const observe = message => {
    const match = message.text().match(/^\[DshWorkbench\] (Fallback|Mounted) (\{.*\})$/);
    if (match) events.push({ event: match[1], ...JSON.parse(match[2]) });
  };
  app.on('console', observe);
  const start = model.calls.length;
  const task = () => currentTask(desktop, title);
  let id;
  const retry = async text => {
    const t0 = performance.now();
    await button(page, '重试').click();
    const client = await waitMounted(desktop, title);
    await client.getByText(text, { exact: true }).first().waitFor();
    assert.equal(task().id, id);
    return Math.round(performance.now() - t0);
  };
  try {
    await step('A3 · 子视图崩溃后原记录可读，重试保留草稿', async () => {
      model.reply('', { text: first });
      await send(title);
      await until(() => task()?.status === 'completed', 'first result');
      id = task().id;
      const client = await waitMounted(desktop, title);
      await client.getByText(first, { exact: true }).first().waitFor();
      await input().fill(draft);
      await client.evaluate(() => window.postMessage({
        type: 'dshHost:workbench:reply', id: crypto.randomUUID(), matched: true,
      }, location.origin));
      await crashPreview(desktop, profile);
      await transcript(page).getByText(first, { exact: true }).first().waitFor();
      assert.equal(await input().inputValue(), draft);
      await capture(page, 'crash-draft');
      const retryMs = await retry(first);
      assert.equal(await input().inputValue(), draft);
      assert.equal(model.calls.length - start, 1);
      return { retryMs };
    });
    await step('A3 / A4 · 已接收的请求跨子视图崩溃完成，重试后收发各一次', async () => {
      model.reply('', { text: second, delay: 3200 });
      await input().press('Enter');
      await until(() => model.calls.length - start === 2, 'request accepted');
      assert.notEqual(task().status, 'completed');
      await crashPreview(desktop, profile);
      await until(() => task()?.status === 'completed', 'interrupted turn completed');
      await transcript(page).getByText(second, { exact: true }).first().waitFor();
      const retryMs = await retry(second);
      assert.equal(model.calls.length - start, 2);
      assert.equal(rows("select count(*) n from cowork_messages where session_id=? and type='user' and content=?", id, draft)[0].n, 1);
      assert.equal(rows("select count(*) n from cowork_messages where session_id=? and type='assistant' and content=?", id, second)[0].n, 1);
      assert.equal(await desktop.native().getByText(second, { exact: true }).filter({ visible: true }).count(), 1);
      assert.equal(await input().inputValue(), '');
      await capture(desktop.native(), 'crash-recovered');
      return { retryMs, calls: model.calls.length - start };
    });
    await step('A3 / A9 · 工作台挂载超时后保留输入，重试只恢复当前任务', async () => {
      const client = desktop.native();
      await button(page.getByRole('complementary'), '新建任务').first().click();
      await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
      // Suppress acknowledgements only in this disposable renderer. Retry
      // starts a new renderer with the original message channel.
      await client.evaluate(() => {
        const post = window.postMessage.bind(window);
        window.heldCount = 0;
        window.postMessage = (message, ...args) => {
          if (message?.type === 'dshHost:workbench:reply') {
            window.heldCount++;
            return;
          }
          return post(message, ...args);
        };
      });
      await session(page, title).first().click();
      await until(() => client.evaluate(() => window.heldCount > 0), 'held navigation acknowledgement', 5000);
      await input().fill(draft);
      // Past the old 650 ms cutoff, the pending view must still own the
      // transcript. Only the real navigation timeout may restore local turns.
      await delay(1000);
      assert.equal(await transcript(page).getAttribute('aria-busy'), 'true');
      assert.equal(await transcript(page).locator('[data-turn-index]').count(), 0);
      await page.getByText('正在准备工作台…', { exact: true }).waitFor();
      const held = await client.evaluate(() => window.heldCount);
      assert.equal(held, 1, 'A single history click should dispatch one navigation');
      await page.getByText('工作台加载失败，已保留当前对话。').waitFor({ timeout: 20_000 });
      await transcript(page).getByText(second, { exact: true }).first().waitFor();
      assert.equal(await transcript(page).getAttribute('aria-busy'), 'false');
      await until(() => client.isClosed(), 'disposal of timed-out child', 5000);
      assert.equal(await transcript(page).evaluate(n => n.inert), false);
      assert.equal(await input().inputValue(), draft);
      const timeout = events.find(e => e.reason === 'timeout');
      assert(timeout?.ms >= 14_999, 'Expected the real navigation deadline to expire');
      await capture(page, 'timeout-draft');
      const retryMs = await retry(second);
      assert.equal(await input().inputValue(), draft);
      assert.equal(model.calls.length - start, 2);
      return { held, timeoutMs: timeout.ms, retryMs };
    });
    await step('A8 / A9 · 匿名耗时、过期回执、故障与恢复次数', async () => {
      const stats = await until(() => events.find(e => e.event === 'Mounted' && e.recovered === 3), 'recovery metrics', 5000);
      const failures = events.filter(e => e.event === 'Fallback');
      assert.deepEqual(failures.map(e => e.reason), ['renderer-gone', 'renderer-gone', 'timeout']);
      assert(stats.stale > 0 && stats.firstMs.n >= 4 && stats.readyMs > 0);
      const report = JSON.stringify(events);
      for (const privateValue of [title, draft, id, task().claude_session_id, profile.dir, 'http:', 'token=']) {
        assert(!report.includes(privateValue), 'Diagnostics must exclude customer data');
      }
      return stats;
    });
  } finally {
    app.off('console', observe);
  }
}

async function verifyStartupComposition({ desktop, step, model, capture }) {
  await step('A1 / A9 · 冷启动接管会话时保留拼音，确认后继续输入', async () => {
    const { page, input } = desktop;
    const calls = model.calls.length;
    const id = currentTask(desktop, title).id;
    // On slower dev-server startups (e.g. CI), the background preview can finish
    // warming before Home becomes interactive. Release any idle preview so
    // opening the session exercises a genuine cold-preview handoff during IME.
    if (desktop.native()) {
      await until(async () => {
        await page.evaluate(() => window.electron.dshHost.workbench.releaseIdlePreview());
        return !desktop.native();
      }, 'cold preview before startup composition', 10_000);
    }
    await session(page, title).first().click();
    await page.waitForFunction(id =>
      document.querySelector('[data-workbench-composer]')?.dataset.workbenchComposer === id, id);
    // A cold open keeps the local reply visible until DSH takes over. Only
    // switches between mounted transcripts use the waiting placeholder.
    const local = transcript(page);
    assert.equal(await local.getAttribute('aria-busy'), 'false');
    await local.getByText(second, { exact: true }).first().waitFor();
    const editor = input();
    const prefix = '确认会议日期，';
    await editor.fill(prefix);
    const start = performance.now();
    let elapsed;
    await compose(editor, '明天', async () => {
      assert.equal(await local.evaluate(n => n.inert), false, 'Expected a cold preview');
      const client = await waitMounted(desktop, title);
      await client.getByText(second, { exact: true }).first().waitFor();
      elapsed = Math.round(performance.now() - start);
    });
    await page.keyboard.insertText('。');
    assert.equal(await editor.inputValue(), prefix + '明天。');
    assert.equal(currentTask(desktop, title).id, id);
    assert.equal(model.calls.length, calls);
    await capture(desktop.native(), 'startup-ime');
    return { elapsed, compositionPreserved: true, extraCalls: model.calls.length - calls };
  });
}

module.exports = { verifyStability, verifyStartupComposition, crashPreview };
