const assert = require('node:assert/strict');
const artifactUI = require('./artifact-ui.cjs');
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
  let wordTab;
  const word = () => pages().find(p => p.url().includes('/word-panel.html'));
  await step('A5 · 从会话原生标题栏打开可信 Word 编辑器', async () => {
    await send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', 'Word task');
    const client = await waitMounted(desktop, title);
    const start = model.calls.length;
    await input().fill('待核对的文档');
    await button(client, panel).click();
    await button(await waitForArtifact(page, client), '新建文档').first().click();
    wordTab = artifactUI.title(client, path.basename(file));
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
      const guide = await artifactUI.showGuide(page, client);
      await button(guide.getByRole('group', { name: '插件', exact: true }), '上下文').click();
      await waitForPluginPanel(page, client);
      await client.locator('[data-sidebar-right-open]').getByText('Token 统计', { exact: true }).first().waitFor();
      await wordTab.click();
      await until(hasNote, 'unsaved Word content after plugin switch');
      assert(await wordTab.isVisible() && await hasNote());
      assert.equal(await input().inputValue(), '待核对的文档');
      assert.equal(model.calls.length, before);
      await area.click({ position: { x: 90, y: 64 } });
    }
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => readPart(file, 'word/document.xml').includes(note), 'saved Word content');
    await capture(editor, 'word');
    await artifactUI.collapse(page, desktop.native());
    const client = await waitMounted(desktop, title);
    assert.equal(await input().inputValue(), '待核对的文档');
    await button(client, panel).click();
    await until(() => transcript(page).evaluate(n => n.inert), 'panel re-open alongside DSH');
    await until(async () => await editor.evaluate(() => innerWidth > 200 && innerWidth < 600)
      && await artifactUI.toggle(client).isVisible(), 'native view respects panel bounds');
    await until(hasNote, 'Word retained text');
    await area.click({ position: { x: 90, y: 64 } });
    await editor.keyboard.press('ControlOrMeta+z');
    await until(async () => !(await hasNote()), 'undo after hide');
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await until(hasNote, 'redo after hide');
    await editor.keyboard.press('ControlOrMeta+s');
    await artifactUI.closeTab(wordTab);
    await wordTab.waitFor({ state: 'hidden' });
    await waitMounted(desktop, title);
    assert(readPart(file, 'word/document.xml').includes(note));
  });
}

module.exports = { verifyWord, readPart };
