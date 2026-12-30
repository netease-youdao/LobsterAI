// Local account service. Only the isolated DB, loopback API and test tokens are used.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { modelId } = require('./model.cjs');
const { session, waitMounted, button, currentTask } = require('./sessions.cjs');

const plan = {
  modelId: 'workbench-plan', modelName: 'Workbench Plan', provider: 'openai', apiFormat: 'openai',
  contextWindow: 128000, supportsImage: false, supportsThinking: true, accessible: true,
  thinkingConfig: {
    options: [
      { level: 'off', openclawLevel: 'off' },
      { level: 'high', openclawLevel: 'high' },
      { level: 'max', openclawLevel: 'xhigh' },
    ],
    defaultLevel: 'high',
  },
  requestCapabilities: ['lobsterai-options-v1'],
};
const users = {
  A: { userId: 71301, nickname: 'WB Alpha', subscriptionStatus: 'active' },
  B: { userId: 71302, nickname: 'WB Beta', subscriptionStatus: 'active' },
};

function prepareAccounts(profile, model) {
  assert.equal(new URL(model.url).hostname, '127.0.0.1');
  const tokens = new Map();
  const codes = new Map();
  const issue = account => {
    const accessToken = randomUUID();
    tokens.set('Bearer ' + accessToken, account);
    return { accessToken, refreshToken: randomUUID() };
  };
  const accountFor = req => tokens.get(req.headers.authorization);
  const used = { A: 0, B: 0 };
  const quota = account => ({ subscriptionStatus: 'active', monthlyCreditsLimit: 900, monthlyCreditsUsed: used[account] });
  const get = (path, handler) => model.routes.set('GET ' + path, req => {
    const owner = accountFor(req);
    return owner ? { code: 0, data: handler(owner) } : { code: 401 };
  });
  get('/api/user/profile', owner => users[owner]);
  get('/api/user/quota', quota);
  get('/api/models/available', () => [plan]);
  model.routes.set('POST /api/auth/exchange', async req => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { authCode } = JSON.parse(Buffer.concat(chunks).toString());
    const account = codes.get(authCode);
    if (!account) return { code: 401 };
    codes.delete(authCode);
    return { code: 0, data: { ...issue(account), user: users[account], quota: quota(account) } };
  });
  model.accounts = {
    accountFor, used, get,
    code(account) {
      assert(users[account]);
      const code = randomUUID();
      codes.set(code, account);
      return code;
    },
  };
  const db = sqlite(profile.dbPath, { fileMustExist: true });
  try {
    const set = db.prepare('INSERT INTO kv VALUES (?,?,?)');
    set.run('auth_tokens', JSON.stringify(issue('A')), Date.now());
    set.run('auth_user', JSON.stringify(users.A), Date.now());
    const config = JSON.parse(db.prepare("SELECT value FROM kv WHERE key='app_config'").get().value);
    const custom = config.providers.openai.models.find(m => m.id === modelId);
    custom.supportsThinking = true;
    custom.thinkingLevelMap = { low: 'low', high: 'high' };
    Object.assign(config.model.availableModels[0], custom);
    db.prepare("UPDATE kv SET value=? WHERE key='app_config'").run(JSON.stringify(config));
  } finally {
    db.close();
  }
}

// Exercise a live file handle held by the main renderer, which survives login.
async function openSheet(page, cwd) {
  const XLSX = require('xlsx');
  const file = path.join(cwd, '账号 A.xlsx');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Alpha']]), '核对');
  XLSX.writeFile(book, file);
  const saved = fs.readFileSync(file);
  const handle = await page.evaluate(async name => {
    const sheet = window.electron.artifact.office.sheet;
    const result = await sheet.open(name);
    if (!result.success) throw new Error(result.code);
    const { sessionId, version, readOnly } = result.value;
    return { sessionId, version, readOnly, readable: (await sheet.read(sessionId)).success };
  }, file);
  assert.equal(handle.readable, true);
  assert.deepEqual(handle.readOnly, []);
  return async () => {
    const codes = await page.evaluate(async ({ sessionId, version, bytes }) => {
      const sheet = window.electron.artifact.office.sheet;
      const request = { sessionId, baseVersion: version, bytes: new Uint8Array(bytes), revision: 1 };
      const results = [await sheet.read(sessionId), await sheet.checkpoint(request), await sheet.save(request)];
      return results.map(result => result.success ? 'allowed' : result.code);
    }, { sessionId: handle.sessionId, version: handle.version, bytes: Array.from(saved) });
    assert.deepEqual(codes, ['forbidden', 'forbidden', 'forbidden']);
    assert(fs.readFileSync(file).equals(saved));
    return codes;
  };
}

async function verifyAccounts({ desktop, profile, model, step, capture }, relaunch) {
  const { AuthIpcChannel } = require('../../dist-electron/shared/auth/constants.js');
  const { app, page, rows, input, send } = desktop;
  const titleA = 'WB Alpha 私有会话';
  const titleB = 'WB Beta 私有会话';
  const draft = 'Alpha 未发送草稿';
  const file = path.join(profile.cwd, '未命名文档.docx');
  const prefs = () => page.evaluate(() => window.electron.dshHost.workbench.preferences());
  const scopeA = (await until(prefs, 'workbench account A')).scope;
  const login = async account => {
    const code = model.accounts.code(account);
    await app.evaluate(({ BrowserWindow }, { url, channel, code }) => {
      const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url);
      window.webContents.send(channel, { code });
    }, { url: page.url(), channel: AuthIpcChannel.Callback, code });
    await until(() => {
      const [entry] = rows("SELECT value FROM kv WHERE key='auth_user'");
      return entry && JSON.parse(entry.value).userId === users[account].userId;
    }, 'auth callback ' + account);
    return until(async () => {
      const p = await prefs();
      return p && (p.scope === scopeA) === (account === 'A') && p;
    }, 'workbench account scope ' + account);
  };
  const create = async (title, account) => {
    await send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', 'owned task');
    const id = currentTask(desktop, title).id;
    const [owner] = rows('SELECT owner_user_id FROM cowork_session_ownership WHERE session_id=?', id);
    assert.equal(owner.owner_user_id, String(users[account].userId));
    const client = await waitMounted(desktop, title);
    await client.getByText('工作台测试完成').first().waitFor();
    return client;
  };
  const checkHidden = async (page, title) => {
    const id = currentTask(desktop, title).id;
    await session(page, title).waitFor({ state: 'hidden' });
    const result = await page.evaluate(async id => {
      const { cowork, dshHost } = window.electron;
      const list = await cowork.listSessions();
      const detail = await cowork.getSession(id).catch(() => null);
      const preview = await dshHost.workbench.preview({
        viewId: crypto.randomUUID(), nativeInput: false, currentSessionId: id,
        left: 250, top: 40, bottom: 180, dark: false, language: 'zh',
      });
      return {
        listed: list.success && list.sessions.some(row => row.id === id), ready: list.success,
        readable: !!detail?.session, preview: preview.ok && !preview.useOriginal,
      };
    }, id);
    assert.deepEqual(result, { listed: false, ready: true, readable: false, preview: false });
  };
  let original;
  let assertSheetRevoked;
  let editor;
  let guideClosed;
  let saved;
  await step('A8 · 账号 A 打开历史、保留草稿并保存独立 Word 文件', async () => {
    original = await create(titleA, 'A');
    await input().fill(draft);
    await button(original, '打开预览面板').click();
    const guide = await require('./artifact-ui.cjs').guide(page, original);
    guideClosed = () => guide.isClosed();
    await button(guide, '新建文档').first().click();
    editor = await until(() => desktop.pages().find(p => p.url().includes('/word-panel.html')), 'Word editor');
    const area = editor.locator('.docx-pages');
    await area.click({ position: { x: 90, y: 64 } });
    await editor.keyboard.insertText('Alpha 内部记录');
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => fs.existsSync(file) && require('./office.cjs').readPart(file, 'word/document.xml').includes('Alpha 内部记录'), 'saved file');
    saved = fs.readFileSync(file);
    assertSheetRevoked = await openSheet(page, profile.cwd);
    assert.equal(await input().inputValue(), draft);
    await capture(original, 'account-a');
  });
  let second;
  await step('A8 · 登录 B 后关闭旧视图和文件，丢弃旧请求，拒绝跨账号读取', async () => {
    const route = 'GET /api/user/quota';
    const release = Promise.withResolvers();
    let received = false;
    model.streams.set(route, async (req, res) => {
      model.streams.delete(route);
      received = model.accounts.accountFor(req) === 'A';
      await release.promise;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { monthlyCreditsLimit: 257, monthlyCreditsUsed: 101 } }));
    });
    const late = page.evaluate(async () => (await window.electron.auth.getQuota()).success);
    try {
      await until(() => received, 'A quota request');
      const b = await login('B');
      assert.notEqual(b.scope, scopeA);
    } finally {
      release.resolve();
    }
    assert.equal(await late, false);
    await until(() => original.isClosed() && editor.isClosed() && guideClosed(), 'release previous preview and editor');
    await until(async () => (await input().inputValue()) === '', 'empty composer');
    await checkHidden(page, titleA);
    const oldSheet = await assertSheetRevoked();
    second = await create(titleB, 'B');
    const oldId = currentTask(desktop, titleA).claude_session_id.slice(4);
    const status = await second.evaluate(async sessionId => {
      const method = 'session/projections';
      const result = await fetch('/api/' + method, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', method, rpcId: crypto.randomUUID(), payload: { args: { request: { sessionId } } } }),
      });
      return result.status;
    }, oldId);
    assert.equal(status, 403);
    assert(!JSON.stringify(model.calls.at(-1).messages).includes(titleA));
    assert(fs.readFileSync(file).equals(saved));
    await input().fill('Beta 独立草稿');
    await capture(second, 'account-b');
    return { oldPreviewClosed: original.isClosed(), oldEditorClosed: editor.isClosed(), oldProjection: status, oldSheet, staleQuotaRejected: true };
  });
  await step('A8 · 回到 A 自动恢复工作台和任务，重启后再次核对访问归属', async () => {
    const a = await login('A');
    assert.equal(a.scope, scopeA);
    await until(() => second.isClosed(), 'B preview released');
    await session(page, titleA).first().waitFor({ timeout: 30_000 });
    await checkHidden(page, titleB);
    await assertSheetRevoked();
    await session(page, titleA).first().click();
    const client = await waitMounted(desktop, titleA);
    assert.notEqual(client, original);
    assert.notEqual(await input().inputValue(), 'Beta 独立草稿');
    await capture(client, 'account-a-restored');
    const restored = await relaunch(null, {});
    await checkHidden(restored.page, titleB);
    await session(restored.page, titleA).first().click();
    await waitMounted(restored, titleA);
    assert(fs.readFileSync(file).equals(saved));
    assert.equal(model.calls.length, 2);
    return { accounts: 2, transitions: 2, modelCalls: model.calls.length, preserved: true };
  });
}

module.exports = { prepareAccounts, plan, users, verifyAccounts };
