const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { zipSync, unzipSync } = require('fflate');
const { until } = require('./desktop.cjs');
const { names, fillCell, setTitle, newFile } = require('./office-live.cjs');
const { readPart } = require('./office.cjs');
const { currentTask, waitMounted, button, session } = require('./sessions.cjs');

const title = 'WB-32 文档恢复';
const testCases = [
  ['excel', '新建表格', 'xl/worksheets/sheet1.xml'],
  ['ppt', '新建演示文稿', 'ppt/slides/slide1.xml'],
  ['word', '新建文档', 'word/document.xml'],
];
const external = 'WB-disk-version';
const note = type => '保留的草稿-' + type;
const viewFor = (desktop, type) => type === 'word'
  ? until(() => desktop.pages().find(p => p.url().includes('/word-panel.html')), 'Word editor')
  : desktop.page;

function changeOnDisk(file, part) {
  const archive = unzipSync(fs.readFileSync(file));
  const xml = Buffer.from(archive[part]).toString('utf8');
  archive[part] = Buffer.from(xml + '<!--' + external + '-->');
  const replacement = zipSync(archive);
  fs.writeFileSync(file, replacement);
  return replacement;
}

async function verifyOfficeConflicts({ desktop, profile, model, step, capture }) {
  const { page, send } = desktop;
  const before = model.calls.length;
  await send(title);
  const task = await until(() => currentTask(desktop, title)?.status === 'completed' && currentTask(desktop, title), title);
  assert.equal(fs.realpathSync(task.cwd), fs.realpathSync(profile.cwd));
  const client = await waitMounted(desktop, title);
  await button(client, '打开预览面板').click();
  for (const [type, label, part] of testCases) {
    await step('A5 · ' + type + ' 遇到外部改动保留恢复副本', async () => {
      if (type !== 'excel') await button(page, '添加标签页').first().click();
      await newFile(page, label);
      const file = path.join(profile.cwd, names[type]);
      const editor = await viewFor(desktop, type);
      if (type === 'word') {
        await editor.locator('.docx-pages').first().click({ position: { x: 90, y: 64 }, timeout: 20_000 });
        await editor.keyboard.insertText(note(type));
      } else if (type === 'ppt') {
        await page.getByRole('listbox', { name: '幻灯片列表' }).waitFor({ timeout: 20_000 });
        await setTitle(page, note(type));
      } else {
        await page.getByRole('tab', { name: 'Sheet1' }).waitFor({ timeout: 20_000 });
        await fillCell(page, note(type));
      }
      const changed = changeOnDisk(file, part);
      await editor.keyboard.press('ControlOrMeta+s');
      await editor.getByText(/文件已被其他程序修改/).first().waitFor({ timeout: 10_000 });
      await button(editor, '保留我的编辑').first().click();
      await editor.getByText(/再次点击.*将替换/).first().waitFor();
      assert(fs.readFileSync(file).equals(changed));
      assert(!readPart(file, part).includes(note(type)));
      assert.equal(model.calls.length - before, 1);
      await capture(editor, 'conflict-' + type);
    });
  }
  // Bypass the normal window close and before-quit save handlers on this
  // temporary Electron instance only. The following app has a fresh renderer.
  const { CompanionCapability } = require('../../dist-electron/shared/desktopCompanion/constants.js');
  const companion = await page.evaluate(() => window.electron.desktopCompanion.getState());
  assert.equal(companion.capabilities.selection, CompanionCapability.Off);
  const child = desktop.app.process();
  await desktop.app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 100); });
  await until(() => child.exitCode !== null || child.signalCode !== null, 'abrupt exit');
  assert.equal(child.signalCode, null, 'Unexpected termination by ' + child.signalCode);
  assert.equal(child.exitCode, 0);
}

async function reopen(desktop, type) {
  const { page } = desktop;
  const tab = button(page, names[type]).first();
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  const add = button(page, '添加标签页').first();
  const files = button(page, '文件').first();
  if (!await add.isVisible() && !await files.isVisible()) {
    const client = await waitMounted(desktop, title);
    await button(client, '打开预览面板').click();
    await add.or(files).first().waitFor();
  }
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  if (!await files.isVisible()) await add.click();
  await files.click();
  const tree = page.getByRole('tree', { name: '文件', exact: true });
  await tree.getByRole('treeitem', { name: names[type] }).dblclick();
  await tab.waitFor();
}

async function verifyRestoredOffice({ desktop, profile, model, step, capture }) {
  const { page } = desktop;
  const before = model.calls.length;
  await session(page, title).first().click();
  await waitMounted(desktop, title);
  for (const [type, , part] of testCases) {
    await step('A5 · 异常退出后恢复 ' + type + ' ，二次确认才覆盖', async () => {
      const file = path.join(profile.cwd, names[type]);
      assert(readPart(file, part).includes(external));
      await reopen(desktop, type);
      const editor = await viewFor(desktop, type);
      await editor.getByText(/发现上次未保存的恢复副本/).first().waitFor({ timeout: 20_000 });
      if (type === 'excel') await page.getByRole('tab', { name: 'Sheet1' }).waitFor();
      if (type === 'ppt') await page.getByRole('listbox', { name: '幻灯片列表' }).waitFor();
      if (type === 'word') await editor.locator('.docx-pages').first().waitFor();
      await capture(editor, 'recover-' + type);
      const keep = button(editor, '保留我的编辑').first();
      await keep.click();
      await editor.getByText(/再次点击.*将替换/).first().waitFor();
      assert(readPart(file, part).includes(external));
      await keep.click();
      await until(() => readPart(file, part).includes(note(type)), 'confirmed ' + type);
      assert(!readPart(file, part).includes(external));
      assert.equal(model.calls.length, before);
    });
  }
}

module.exports = { verifyOfficeConflicts, verifyRestoredOffice };
