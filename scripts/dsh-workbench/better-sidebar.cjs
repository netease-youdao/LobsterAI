'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { waitForArtifact, waitForPluginPanel } = require('./panels.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

// Keep this fixture separate from the six-plugin A9 comparison. Exercise
// the published plugin's tree, viewer registration, pager and actual Host.
async function verifyBetterSidebar({ desktop, profile, model, step, capture }) {
  const { page, input, send } = desktop;
  const title = 'WB Better Sidebar A';
  const other = 'WB Better Sidebar B';
  const file = 'wb-test.md';
  const marker = 'Better Sidebar local marker 7441';
  const text = '# Workbench file test\n\n' + marker + '\n';
  const draft = '工作台文件预览草稿';
  const large = 'wb-pages.txt';
  const start = 'First page marker 4033';
  const end = 'Last page marker 9042';
  const largeText = [start, 'a'.repeat(21000), ('b'.repeat(120) + '\n').repeat(1100), end].join('\n');
  const explorer = page.getByRole('group', { name: '插件', exact: true })
    .getByRole('button', { name: /Better Sidebar.*文件/ });
  const outside = path.join(profile.dir, 'outside.md');
  fs.writeFileSync(path.join(profile.cwd, file), text, { flag: 'wx' });
  fs.writeFileSync(path.join(profile.cwd, large), largeText, { flag: 'wx' });
  fs.writeFileSync(outside, 'different test workspace', { flag: 'wx' });
  fs.mkdirSync(path.join(profile.cwd, 'SampleDocs'));
  const task = () => currentTask(desktop, title);
  let client;
  let id;
  const request = (route, payload) => client.evaluate(async ([route, data]) => {
    try {
      const response = await fetch('/sidebar/api/' + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      return response.status;
    } catch {
      return 0; // Chromium canceled the request at onBeforeRequest.
    }
  }, [route, payload]);
  const denied = async (route, payload) => {
    const status = await request(route, payload);
    assert([403, 0].includes(status), route + ' should be refused, got ' + status);
    return status;
  };
  await step('Better Sidebar · 同一工作台区分插件和原有文件入口', async () => {
    assert(profile.versions['dsh-better-sidebar']);
    assert.deepEqual(profile.versionExemptions, {});
    await send(other);
    await (await waitMounted(desktop, other)).getByText('工作台测试完成').first().waitFor();
    await button(page.getByRole('complementary'), '新建任务').first().click();
    await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
    await send(title);
    client = await waitMounted(desktop, title);
    await client.getByText('工作台测试完成').first().waitFor();
    await until(() => task()?.status === 'completed', 'completed session');
    assert.equal(fs.realpathSync(task().cwd), fs.realpathSync(profile.cwd));
    id = task().claude_session_id.replace(/^dsh:/, '');
    await denied('fs.read', { sessionId: id, path: file });
    await input().fill(draft);
    await button(client, '打开预览面板').click();
    await waitForArtifact(page, client);
    await button(page, '文件').first().waitFor();
    await explorer.first().waitFor();
    await button(page, '更多工具').click();
    await button(page, '新建表格').waitFor();
    assert.equal(await explorer.count(), 1, 'already-visible plugin should not repeat in More tools');
    await capture(client, 'better-sidebar-tools');
    await page.keyboard.press('Escape');
    await button(page, '新建表格').waitFor({ state: 'hidden' });
    return { originalFiles: true, deduplicatedMoreTools: true, beforeSelectionBlocked: true };
  });
  await step('Better Sidebar · 工作区目录与 Markdown 原文', async () => {
    await explorer.first().click();
    await waitForPluginPanel(page, client);
    const panel = client.locator('[data-sidebar-right-open]');
    await panel.getByText('SampleDocs', { exact: true }).first().waitFor();
    const row = panel.getByText(file, { exact: true }).first();
    await row.waitFor();
    await capture(client, 'better-sidebar-tree');
    await row.dblclick();
    const reader = panel.getByRole('region', { name: '只读', exact: true });
    const heading = reader.getByRole('heading', { name: 'Workbench file test' });
    await heading.waitFor();
    await reader.getByText(marker, { exact: true }).waitFor();
    assert.equal(await panel.locator('[contenteditable="true"]:visible').count(), 0);
    assert.equal(await panel.getByRole('button', { name: /^(实时|编辑|保存)$/ }).count(), 0);
    await until(() => reader.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.right <= innerWidth + 1;
    }), 'fully visible Better Sidebar preview');
    await capture(client, 'better-sidebar-markdown');
    await button(reader, '查看原文').click();
    assert.equal(await reader.locator('pre').textContent(), text);
    await capture(client, 'better-sidebar-source');
    await button(reader, '返回预览').click();
    await heading.waitFor();
    assert.equal(await input().inputValue(), draft);
    assert.equal(await request('fs.read', { sessionId: id, path: file }), 200);
    return { tree: true, markdown: true, originalText: true, readOnly: true, draftPreserved: true };
  });
  await step('Better Sidebar · 复用超长行文件的只读分页', async () => {
    const panel = client.locator('[data-sidebar-right-open]');
    const row = panel.getByText(large, { exact: true }).filter({ visible: true }).first();
    if (!await row.isVisible()) await button(panel, '文件树面板').click();
    await row.dblclick();
    await panel.getByText(start, { exact: true }).first().waitFor();
    const load = button(panel, '加载全部');
    if (await load.isEnabled()) await load.click();
    await panel.getByText(end, { exact: true }).first().waitFor({ state: 'attached' });
    assert.equal(await panel.locator('[contenteditable="true"]:visible').count(), 0);
    assert.equal(await input().inputValue(), draft);
    assert.equal(await panel.locator('a[download]:visible').count(), 0);
    const blocked = await client.evaluate(async () => {
      const link = document.querySelector('.lob-file-pager a[download]');
      if (!link || new URL(link.href).origin !== location.origin) return false;
      try { return (await fetch(link.href)).status === 403; }
      catch { return true; }
    });
    assert(blocked, 'The pager must not grant direct download access');
    await capture(client, 'better-sidebar-pages');
    return { pagedRead: true, downloadBlocked: blocked, bytes: Buffer.byteLength(largeText), draftPreserved: true };
  });
  await step('Better Sidebar · 拒绝跨目录、跨任务、修改及未授权能力', async () => {
    const second = currentTask(desktop, other).claude_session_id.replace(/^dsh:/, '');
    assert.notEqual(second, id);
    const sample = { sessionId: id, path: file };
    const rejected = {
      outside: await denied('fs.read', { ...sample, path: outside }),
      override: await denied('fs.read', { ...sample, cwd: profile.dir }),
      other: await denied('fs.read', { ...sample, sessionId: second }),
      batch: await denied('fs.trees', { sessionId: id, paths: [profile.cwd, profile.dir] }),
      write: await denied('fs.write', { ...sample, content: 'forbidden' }),
      git: await denied('git.status', { sessionId: id }),
    };
    assert.equal(fs.readFileSync(path.join(profile.cwd, file), 'utf8'), text);
    return { rejected, unchanged: true };
  });
  await step('Better Sidebar · 退出面板和换任务后撤销读取权限', async () => {
    const read = () => denied('fs.read', { sessionId: id, path: file });
    await button(client, '打开预览面板').click();
    await waitForArtifact(page, client);
    await read();
    await button(page, '收起预览面板').click();
    await button(client, '打开预览面板').waitFor();
    assert.equal(await input().inputValue(), draft);
    await session(page, other).click();
    await waitMounted(desktop, other);
    await read();
    await session(page, title).click();
    await waitMounted(desktop, title);
    await read();
    assert.equal(model.calls.length, 2);
    return { closed: true, switched: true, restoredWithoutReadGrant: true, additionalCalls: 0 };
  });
}

module.exports = { verifyBetterSidebar };
