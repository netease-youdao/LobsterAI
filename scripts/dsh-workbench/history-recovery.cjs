'use strict';

// Exercise a persisted, truncated bill with an ordinary DSH Markdown reply.
// The account, API, history and project are created by the loopback runner.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { selectHistory } = require('./history-pages.cjs');
const { currentTask, waitMounted } = require('./sessions.cjs');
const { surface } = require('./artifact-ui.cjs');

async function verifyHistoryRecovery({ desktop, model, step, profile, capture }, relaunch) {
  assert.equal(new URL(model.url).hostname, '127.0.0.1');
  const title = 'WB 历史交付';
  const dir = path.join(profile.cwd, '交付 files');
  fs.mkdirSync(dir, { recursive: true });
  const names = ['index.html', '封面.png', 'README.md', '说明.txt', '移动版.png'];
  const icon = path.resolve(__dirname, '../../build/icons/png/256x256.png');
  for (const name of names) {
    const file = path.join(dir, name);
    if (name.endsWith('.png')) fs.copyFileSync(icon, file);
    else fs.writeFileSync(file, name.endsWith('.html') ? '<h1>Web42</h1>' : 'Delivery42 ' + name);
  }
  const links = names.map(name => '[' + name + '](' + pathToFileURL(path.join(dir, name)).href + ')');
  const traceId = randomUUID().replaceAll('-', '');
  const partial = {
    billingScope: 'personal', traceId, requestCount: 1000, creditsUsed: 100, displayCreditsUsed: 100,
    failedRequestCount: 0, models: ['test'], uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0,
  };
  const snapshot = { found: true, turnId: traceId, sessionId: 'ledger-task', snapshotId: '3678:1260',
    startDate: '2026-12-28', endDate: '2026-12-29' };
  const queries = [];
  const mock = (name, check, data) => model.routes.set('GET ' + name, req => {
    const params = new URL(req.url, model.url).searchParams;
    if (model.accounts.accountFor(req) !== 'A' || !check(params)) return { code: 403 };
    queries.push(name);
    return { code: 0, data };
  });
  mock('/api/usage/llm-traces/' + traceId, query => query.has('since'), partial);
  mock('/api/user/usage-conversations/locate', query => query.get('traceId') === traceId, snapshot);
  mock('/api/user/usage-conversations/turn', query => query.get('pageSize') === '1'
    && ['sessionId', 'turnId', 'startDate', 'endDate', 'snapshotId'].every(key => query.get(key) === snapshot[key]), {
    summary: { ...partial, requestCount: 1260, creditsUsed: 126.012, displayCreditsUsed: 126.02 }, calls: { total: 1260 },
  });

  await step('历史交付 · 重启后自动恢复整轮用量', async () => {
    model.reply('', { text: '## Delivery42\n\n' + links.concat(links[0]).join(' · ') });
    await desktop.send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', 'history reply', 45000);
    const id = currentTask(desktop, title).id;
    const before = model.calls.length;
    desktop = await relaunch(p => {
      // Seed the signed-in fixture alongside the old local history, before
      // the account's first launch. Do not rewrite account-owned messages.
      require('./accounts.cjs').prepareAccounts(p, model);
      const db = sqlite(p.dbPath, { fileMustExist: true });
      try {
        const row = db.prepare("select id,metadata from cowork_messages where session_id=? and type='user'").get(id);
        const metadata = JSON.parse(row.metadata || '{}');
        metadata.llmTrace = { traceId, startedAt: Date.now() - 180000 };
        metadata.turnUsage = { ...partial, status: 'partial', observedCompletedRequests: 1260,
          inputTokens: 100, totalTokens: 150, updatedAt: Date.now() - 120000 };
        db.prepare('update cowork_messages set metadata=? where session_id=? and id=?')
          .run(JSON.stringify(metadata), id, row.id);
      } finally {
        db.close();
      }
    }, { reuseWorkingDirectory: true });
    // A prewarmed WebContentsView may still be loading its first transcript.
    await until(() => desktop.native(), 'prewarmed workbench');
    await selectHistory(desktop, title, 'Delivery42');
    const client = await waitMounted(desktop, title);
    const opening = await desktop.page.evaluate(() => window.historyOpen);
    assert.equal(opening.waitingFrames, 0, 'Prewarming hid the first local history');
    assert.equal(opening.blankAfterContent, false);
    await client.locator('.lob-credits-chip').filter({ hasText: '126.02' }).waitFor();
    assert.doesNotMatch(await client.locator('.lob-credits-chip').innerText(), /≥/);
    const [bill] = desktop.rows("select metadata from cowork_messages where session_id=? and type='user'", id);
    const { turnUsage } = JSON.parse(bill.metadata);
    assert.equal(turnUsage.status, 'settled');
    assert.equal(turnUsage.requestCount, 1260);
    assert.equal(queries.length, 3);
    assert.equal(model.calls.length, before);
    return { requests: turnUsage.requestCount, lookups: queries.length, opening };
  });

  await step('历史交付 · 文内链接和卡片共用右侧预览', async () => {
    const { page, native } = desktop;
    const client = native();
    const buttons = client.locator('[data-turn-tail] button[data-lob-document]');
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 4);
    await client.locator('.lob-more-files').click();
    const paths = await buttons.evaluateAll(nodes => nodes.map(node => node.title));
    assert.deepEqual(paths.map(value => path.normalize(value)), names.map(name => path.join(dir, name)));
    await capture(client, 'history-files');
    const link = client.locator('[data-chat-flow] a[href^="file:"]').filter({ hasText: 'README.md' });
    await link.click();
    const guest = await surface(page, '[data-artifact-tab-body]');
    await guest.getByText('Delivery42 README.md', { exact: false }).first().waitFor();
    await buttons.last().click();
    await guest.waitForFunction(() => [...document.images].some(img => img.complete && img.naturalWidth === 256));
    await buttons.first().click();
    await surface(page, '[data-artifact-surface="lobster-browser"]');
    await until(() => desktop.app.evaluate(async ({ webContents }) => {
      const web = webContents.getAllWebContents().find(w => w.getType() === 'webview' && !w.isLoading());
      return web?.executeJavaScript("!window.electron && document.body.innerText.includes('Web42')");
    }), 'HTML in guest');
    return { files: names.length, duplicateExcluded: true };
  });
}

module.exports = { verifyHistoryRecovery };
