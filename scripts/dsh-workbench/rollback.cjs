const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite = require('better-sqlite3');
const { setEmergencyDisabled, until } = require('./desktop.cjs');
const { currentTask, session, waitMounted, transcript, button } = require('./sessions.cjs');
const { names, fillCell, newFile } = require('./office-live.cjs');
const artifactUI = require('./artifact-ui.cjs');
const { readPart } = require('./office.cjs');

const title = 'WB-40 回退演练';
const requestId = 'workbench-lost-response';
const prompt = 'WB 收不到页面回执';
const note = '回退前的草稿';
const prefs = page => page.evaluate(() => window.electron.dshHost.workbench.preferences());
const current = desktop => currentTask(desktop, title);
const count = (desktop, content) => desktop.rows("select count(*) n from cowork_messages where type='user' and content=?", content)[0].n;

async function openSettings(page, available = true) {
  await button(page, '设置').click();
  await page.getByRole('button', { name: '插件', exact: true }).first().click();
  await page.getByText('扩展智能体的工具、面板与工作流。').waitFor();
  const formats = page.getByRole('checkbox', { name: 'XLSX' });
  if (available) await formats.waitFor();
  else assert.equal(await formats.count(), 0);
  assert.equal(await page.getByRole('switch', { name: '试用整窗工作台' }).count(), 0);
  assert.equal(await page.getByText('试用整窗工作台').count(), 0);
}

async function enable(desktop) {
  await setEmergencyDisabled(desktop, false);
  return waitMounted(desktop, title);
}

async function fallback(desktop) {
  const { page } = desktop;
  await setEmergencyDisabled(desktop, true);
  await until(() => transcript(page).evaluate(n => !n.inert), 'original view');
  assert.equal(await prefs(page), null);
  assert.equal(await page.evaluate(() => window.electron.dshHost.workbench.warmPreview()), false);
}

async function verifyRollback({ desktop, model, profile, capture, step }) {
  const { page, send, rows, native, input } = desktop;
  const done = () => until(() => current(desktop)?.status === 'completed', 'completed');
  const before = model.calls.length;
  await step('A10 · 新配置默认启用，无试用和切回入口，单独关闭表格并排显示', async () => {
    await until(native, 'automatic workbench prewarm');
    assert.equal(rows("SELECT key FROM kv WHERE key GLOB 'dsh_workbench_*'").length, 0);
    assert.equal(await button(page, '切回现版').count(), 0);
    await openSettings(page);
    await page.getByText('正在加载插件列表…').waitFor({ state: 'hidden' });
    await capture(page, 'plugin-settings');
    const sheetToggle = page.getByRole('checkbox', { name: 'XLSX' });
    await sheetToggle.uncheck();
    await until(async () => !(await prefs(page)).office.includes('xlsx'), 'format preference');
    assert.equal(await page.getByRole('checkbox', { name: 'PPTX' }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: 'DOCX' }).isChecked(), true);
    await capture(page, 'preferences');
    await page.keyboard.press('Escape');
    await send(title);
    await done();
    const client = await waitMounted(desktop, title);
    await client.getByText('工作台测试完成').first().waitFor();
    assert.equal(await button(page, '切回现版').count(), 0);
    await capture(client, 'default-conversation');
    await button(client, '打开预览面板').click();
    await newFile(await artifactUI.guide(page, client), '新建表格');
    await page.getByRole('tab', { name: 'Sheet1' }).waitFor({ timeout: 20_000 });
    await until(() => transcript(page).evaluate(n => !n.inert), 'sheet-only fallback');
    await transcript(page).getByText('工作台测试完成').first().waitFor();
    await button(page, '收起预览面板').click();
    await waitMounted(desktop, title);
    assert.equal(model.calls.length, before + 1);
  });

  await step('A10 · 编辑中回退保留表格修改、撤销链及输入草稿', async () => {
    const source = current(desktop);
    await openSettings(page);
    await page.getByRole('checkbox', { name: 'XLSX' }).check();
    await until(async () => (await prefs(page)).office.includes('xlsx'), 'sheet rollout');
    await page.keyboard.press('Escape');
    const client = await waitMounted(desktop, title);
    await input().fill(note);
    // Re-enabling the format may already have restored the active DSH tab.
    if (await artifactUI.toggle(client).isVisible()) await artifactUI.collapse(page, client);
    await button(client, '打开预览面板').click();
    const editor = await artifactUI.surface(page, '[data-artifact-tab-body]');
    await editor.getByRole('tab', { name: 'Sheet1' }).waitFor();
    await until(() => transcript(page).evaluate(n => n.inert), 'side by side');
    const file = path.join(profile.cwd, names.excel);
    const hasText = () => readPart(file, 'xl/worksheets/sheet1.xml').includes('回退演练');
    await fillCell(editor, '回退演练');
    await fallback(desktop);
    await until(hasText, 'pending edit persisted');
    assert.equal(await input().inputValue(), note);
    // The session keeps its trusted editor (and native undo manager)
    // while the conversation returns to the desktop transcript.
    await page.locator('[data-retained-editor]').waitFor({ timeout: 5000 });
    const exposed = () => desktop.app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()
      .some(w => w.contentView.children.some(v => v.webContents?.getURL() === url && v.getVisible()
        && v.getBounds().width > 100 && v.getBounds().height > 100)), editor.url());
    await until(exposed, 'editor visible over local panel', 5000);
    await button(editor, '撤销').click();
    await until(() => !hasText(), 'undo after rollback');
    await button(editor, '重做').click();
    await until(hasText, 'redo after rollback');
    await capture(page, 'editing-rollback');
    await capture(editor, 'editing-rollback-sheet');
    await button(page, '收起预览面板').click();
    await until(async () => !await exposed(), 'released fallback preview');
    assert.deepEqual(current(desktop), source);
    assert.equal(model.calls.length, before + 1);
  });

  await step('A8 / A10 · 审批中触发紧急停用，原审批只答复一次', async () => {
    await enable(desktop);
    const text = 'WB 回退审批';
    const file = path.join(profile.dir, 'approval-only.txt');
    const start = model.calls.length;
    model.reply(text, { tool: 'write', args: {
      file_path: file, content: 'demo', sandbox_permissions: 'danger-full-access', justification: '隔离环境回退验收',
    } });
    await send(text);
    await button(page, '拒绝').waitFor();
    await fallback(desktop);
    await capture(page, 'approval-rollback');
    assert.equal(await button(page, '拒绝').count(), 1);
    await button(page, '拒绝').click();
    await done();
    assert.equal(count(desktop, text), 1);
    assert.equal(model.calls.length - start, 2);
    assert.match(JSON.stringify(model.calls.at(-1).messages.at(-1)), /reject|denied/i);
    assert.equal(fs.existsSync(file), false);
    assert.equal(rows("select count(*) n from cowork_messages where session_id=? and type='tool_result'", current(desktop).id)[0].n, 1);
  });

  await step('A4 / A10 · 提交后丢弃回执，在途回退，重新启用后重复同一请求', async () => {
    const client = await enable(desktop);
    const source = current(desktop);
    const start = model.calls.length;
    model.reply(prompt, { text: '只执行一次的回执', delay: 4000 });
    const request = { sessionId: source.claude_session_id.slice(4), requestId, content: [{ type: 'text', text: prompt }] };
    await input().fill(note);
    const submit = async (client, ignore) => client.evaluate(async ({ request, ignore }) => {
      const method = 'session/prompt';
      const result = fetch('/api/' + method, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args: { request } } }),
      });
      if (ignore) {
        void result.catch(() => {});
        return;
      }
      return (await (await result).json()).result.value?.accepted;
    }, { request, ignore });
    await submit(client, true);
    await until(() => model.calls.length > start, 'admitted turn');
    assert.equal(current(desktop).status, 'running');
    await fallback(desktop);
    assert.equal(current(desktop).id, source.id);
    await done();
    await transcript(page).getByText('只执行一次的回执').first().waitFor();
    assert.equal(await input().inputValue(), note);
    const resumed = await enable(desktop);
    assert.equal(await submit(resumed, false), true);
    assert.equal(count(desktop, prompt), 1);
    assert.equal(model.calls.length - start, 1);
    assert.equal(current(desktop).claude_session_id, source.claude_session_id);
    await capture(resumed, 'resumed');
    return { nativeSubmissions: 2, userRows: 1, calls: 1 };
  });
}

// Simulate an old installation that turned off the trial. Only touch the
// disposable SQLite file between launches, after the Office test saved it.
function seedLegacyPreference({ dbPath }) {
  const db = sqlite(dbPath, { fileMustExist: true });
  try {
    const entries = db.prepare("SELECT key, value FROM kv WHERE key GLOB 'dsh_workbench_*'").all();
    assert.equal(entries.length, 1);
    const { key, value } = entries[0];
    const { scope } = JSON.parse(value);
    assert.equal(key, 'dsh_workbench_' + scope);
    const legacy = { scope, enabled: false, office: ['docx', 'pptx'] };
    db.prepare('UPDATE kv SET value=? WHERE key=?').run(JSON.stringify(legacy), key);
  } finally {
    db.close();
  }
}

async function verifyDisabledBuild({ desktop, model, step, capture }) {
  await step('A8 / A10 · 紧急关闭覆盖本地偏好，原任务可读，拒绝旧入口', async () => {
    const { page, native } = desktop;
    const before = model.calls.length;
    await session(page, title).first().click();
    await transcript(page).getByText('只执行一次的回执').first().waitFor();
    assert.equal(await prefs(page), null);
    assert.equal(await page.evaluate(() => window.electron.dshHost.workbench.warmPreview()), false);
    assert.equal(await button(page, '切回现版').count(), 0);
    assert.equal(native(), undefined);
    assert.equal(count(desktop, prompt), 1);
    assert.equal(model.calls.length, before);
    await capture(page, 'emergency-fallback');
  });
}

async function verifyReenabled({ desktop, profile, model, capture, step }) {
  await step('A10 · 忽略旧试用关闭值，保留 Office 偏好、原任务、隐私设置和插件', async () => {
    const { page, rows } = desktop;
    const before = model.calls.length;
    await session(page, title).first().click();
    const client = await waitMounted(desktop, title);
    await client.getByText('只执行一次的回执').first().waitFor();
    const { scope, office } = await prefs(page);
    assert.deepEqual(office, ['docx', 'pptx']);
    const saved = JSON.parse(rows('SELECT value FROM kv WHERE key=?', 'dsh_workbench_' + scope)[0].value);
    assert.equal(saved.enabled, false);
    assert.equal(await button(page, '切回现版').count(), 0);
    assert.equal(count(desktop, prompt), 1);
    assert.equal(model.calls.length, before);
    assert.equal(rows('select count(*) n from local_dsh_session_bindings where cowork_session_id=?', current(desktop).id)[0].n, 1);
    assert.equal(JSON.parse(rows("select value from kv where key='app_config'")[0].value).usageAnalyticsEnabled, false);
    const installed = await page.evaluate(async () => (await window.electron.dshHost.listPlugins()).plugins.map(p => [p.name, p.version]));
    for (const [name, version] of Object.entries(profile.versions)) assert.equal(new Map(installed).get(name), version);
    assert(readPart(path.join(profile.cwd, names.excel), 'xl/worksheets/sheet1.xml').includes('回退演练'));
    await capture(client, 'after-rollback');
  });
  await step('A8 / A10 · 首次读取偏好时版本未知，Host 就绪后自动恢复默认工作台', async () => {
    const { app, page, input } = desktop;
    const before = model.calls.length;
    // Simulate the cold-start race only for this test window. Leave the
    // stored preference and the process-wide handler intact.
    const channel = await page.evaluate(async () => (await import('/src/shared/dshEngine/workbench.ts')).WorkbenchIpc.Preferences);
    const id = await app.evaluate(({ webContents }, { url, channel }) => {
      const wc = webContents.getAllWebContents().find(candidate => candidate.getURL() === url);
      wc.ipc.handle(channel, () => {
        wc.missedPreferences = (wc.missedPreferences || 0) + 1;
        return null;
      });
      return wc.id;
    }, { url: page.url(), channel });
    let missed;
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await input().waitFor({ timeout: 30_000 });
      await openSettings(page, false);
      await page.keyboard.press('Escape');
    } finally {
      missed = await app.evaluate(({ webContents }, { id, channel }) => {
        const wc = webContents.fromId(id);
        wc.ipc.removeHandler(channel);
        return wc.missedPreferences;
      }, { id, channel });
    }
    assert(missed > 0);
    await page.evaluate(async () => { await window.electron.dshHost.restart(); });
    await session(page, title).first().click();
    await waitMounted(desktop, title);
    assert.equal(count(desktop, prompt), 1);
    assert.equal(model.calls.length, before);
    return { missed };
  });
}

module.exports = { seedLegacyPreference, verifyRollback, verifyDisabledBuild, verifyReenabled };
