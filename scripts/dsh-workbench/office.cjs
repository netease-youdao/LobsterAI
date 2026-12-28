const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { unzipSync } = require('fflate');
const { until } = require('./desktop.cjs');
const { waitForArtifact, waitForPluginPanel } = require('./panels.cjs');
const { waitMounted, button, currentTask, transcript } = require('./sessions.cjs');

const title = 'WB 文档会话';
const panel = '打开预览面板';

function readPart(file, name) {
  return Buffer.from(unzipSync(fs.readFileSync(file))[name]).toString('utf8');
}

async function verifyWord({ desktop, model, profile, step, capture }) {
  const { page, pages, send, input } = desktop;
  const note = '工作台 Word 交付检查';
  const file = path.join(profile.cwd, '未命名文档.docx');
  const wordTab = button(page.locator('[data-skin-session-titlebar]'), path.basename(file));
  const word = () => pages().find(p => p.url().includes('/word-panel.html'));
  await step('A5 · 从会话原生标题栏打开可信 Word 编辑器', async () => {
    await send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', 'Word task');
    const client = await waitMounted(desktop, title);
    const start = model.calls.length;
    await input().fill('待核对的文档');
    await button(client, panel).click();
    await button(page, '新建文档').click();
    const editor = await until(word, 'trusted Word panel');
    await editor.locator('.docx-pages').waitFor({ timeout: 20_000 });
    assert.equal(await client.evaluate(() => typeof window.electron), 'undefined');
    const forbidden = await page.evaluate(async path => (await window.electron.artifact.office.word.open(path)).success, file);
    assert.equal(forbidden, false);
    assert.equal(model.calls.length, start);
    assert.equal(await input().inputValue(), '待核对的文档');
  });
  await step('A5 · 编辑、撤销、重做、保存、收起和重开 DOCX', async () => {
    const editor = word();
    const area = editor.locator('.docx-pages');
    await area.click({ position: { x: 90, y: 64 } });
    await editor.keyboard.insertText(note);
    const hasNote = async () => (await area.innerText()).includes(note);
    await until(hasNote, 'typed text');
    await editor.keyboard.press('ControlOrMeta+z');
    await until(async () => !(await hasNote()), 'undo text');
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await until(hasNote, 'redo text');
    if (profile.versions['dsh-context']) {
      const client = await waitMounted(desktop, title);
      const before = model.calls.length;
      await button(page, '添加标签页').click();
      await waitForArtifact(page, client);
      await button(page.getByRole('group', { name: '插件', exact: true }), '上下文').click();
      await waitForPluginPanel(page, client);
      await client.locator('[data-sidebar-right-open]').getByText('Token 统计', { exact: true }).first().waitFor();
      await button(client, panel).click();
      await waitForArtifact(page, client);
      await wordTab.click();
      await until(hasNote, 'unsaved Word content after plugin switch');
      const tools = page.getByRole('combobox', { name: '与当前标签页一起打开插件' });
      const open = async label => {
        const selected = await tools.locator('optgroup[label="' + label + '"] option').filter({ hasText: '上下文' }).getAttribute('value');
        assert(selected);
        await tools.selectOption(selected);
      };
      await open('并排打开');
      await button(page, '收起并排插件').waitFor();
      await client.waitForFunction(() => {
        const dock = document.querySelector('[data-sidebar-right-open] [data-dockkit-host="dock"]');
        return dock && dock.getBoundingClientRect().left <= 1 && dock.getBoundingClientRect().width >= innerWidth - 2;
      });
      await client.locator('[data-sidebar-right-open]').getByText('Token 统计', { exact: true }).first().waitFor();
      assert(await wordTab.isVisible() && await hasNote());
      await capture(client, 'word-beside-context');
      await client.locator('[data-sidebar-right-open] [data-sidebar-right-toggle]:visible').first().click();
      await button(page, '收起并排插件').waitFor({ state: 'hidden' });
      assert(await wordTab.isVisible() && await hasNote());
      await open('并排打开');
      await button(page, '收起并排插件').click();
      await button(page, '收起并排插件').waitFor({ state: 'hidden' });
      await open('在窗口内浮动');
      await client.getByText('Token 统计', { exact: true }).filter({ visible: true }).first().waitFor();
      await capture(client, 'word-floating-context');
      assert(await wordTab.isVisible() && await hasNote());
      assert.equal(await input().inputValue(), '待核对的文档');
      assert.equal(model.calls.length, before);
      await area.click({ position: { x: 90, y: 64 } });
    }
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => readPart(file, 'word/document.xml').includes(note), 'saved Word content');
    await capture(editor, 'word');
    await button(page, '收起预览面板').click();
    const client = await waitMounted(desktop, title);
    assert.equal(await input().inputValue(), '待核对的文档');
    await button(client, panel).click();
    await until(() => transcript(page).evaluate(n => n.inert), 'panel re-open alongside DSH');
    await until(async () => await client.evaluate(() => window.innerWidth < 600), 'native view respects panel bounds');
    await until(hasNote, 'Word retained text');
    await area.click({ position: { x: 90, y: 64 } });
    await editor.keyboard.press('ControlOrMeta+z');
    await until(async () => !(await hasNote()), 'undo after hide');
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await until(hasNote, 'redo after hide');
    await editor.keyboard.press('ControlOrMeta+s');
    await button(page, '关闭标签页').first().click();
    await wordTab.waitFor({ state: 'hidden' });
    await waitMounted(desktop, title);
    assert(readPart(file, 'word/document.xml').includes(note));
  });
}

module.exports = { verifyWord, readPart };
