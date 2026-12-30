const assert = require('node:assert/strict');
const artifactUI = require('./artifact-ui.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, waitMounted, transcript } = require('./sessions.cjs');
const { readPart } = require('./office.cjs');

const title = 'WB-31 编辑验收';
const names = { excel: '未命名表格.xlsx', ppt: '未命名演示文稿.pptx', word: '未命名文档.docx' };
const xlsx = 'xl/worksheets/sheet1.xml';
const pptx = 'ppt/slides/slide1.xml';
const docx = 'word/document.xml';
const draft = '仅保留在会话的草稿';

async function newFile(page, name) {
  const entry = button(page, name).first();
  if (!await entry.isVisible()) await button(page, '更多工具').first().click();
  await entry.click();
}

async function fillCell(page, text, x = 70, y = 30) {
  const grid = page.locator('canvas:visible').last();
  await grid.dblclick({ position: { x, y } });
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
  await until(() => button(page, '撤销').first().isEnabled(), 'Excel edit');
}

async function setTitle(page, text) {
  const target = page.getByText('单击此处添加标题', { exact: true }).last();
  const box = await target.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.insertText(text);
  await page.keyboard.press('Escape');
  await page.getByText(text, { exact: true }).last().waitFor();
}

async function verifyOffice({ desktop, model, profile, step, capture }, enabled = true) {
  const { page: main, native, input, pages, send } = desktop;
  let page = main;
  const mode = enabled ? '工作台' : '现版';
  const file = name => path.join(profile.cwd, names[name]);
  const sheet = () => readPart(file('excel'), xlsx);
  const slides = () => readPart(file('ppt'), pptx);
  const word = () => readPart(file('word'), docx);
  const completed = () => until(() => currentTask(desktop, title)?.status === 'completed', 'office completion');
  const control = name => {
    if (enabled && Object.values(names).includes(name)) return artifactUI.title(native(), name).first();
    if (enabled && name === '添加标签页') return button(native(), '新标签页').first();
    if (enabled && name === '收起预览面板') return artifactUI.toggle(native());
    return button(page, name).first();
  };
  const baseline = model.calls.length;
  const checkSplit = async () => {
    if (!enabled) return;
    const client = native();
    await until(async () => {
      const column = await transcript(main).boundingBox();
      const width = await client.evaluate(() => innerWidth);
      const right = await client.locator('[data-sidebar-right-open]:visible').first().boundingBox();
      return column && right && right.width > 200 && right.width < 620 && Math.abs(column.width - width) <= 1
        && Math.abs(right.x + right.width - width) <= 2;
    }, 'separate native and editor bounds');
    assert(await transcript(main).evaluate(node => node.inert));
    assert.equal(await client.evaluate(() => typeof window.electron), 'undefined');
  };
  const frames = async name => {
    await capture(page, name);
    if (enabled) await capture(native(), name + '-conversation');
  };

  await step('A5 · ' + mode + '新建 XLSX、写入、撤销、重做和保存', async () => {
    await send(title);
    await completed();
    assert.equal(fs.realpathSync(currentTask(desktop, title).cwd), fs.realpathSync(profile.cwd));
    const client = enabled ? await waitMounted(desktop, title) : main;
    await input().fill(draft);
    await button(client, '打开预览面板').click();
    page = await artifactUI.guide(main, client);
    await newFile(page, '新建表格');
    await page.getByRole('tab', { name: 'Sheet1' }).waitFor({ timeout: 20_000 });
    await checkSplit();
    await fillCell(page, '核对42');
    await control('撤销').click();
    await until(() => control('重做').isEnabled(), 'Excel redo');
    await control('重做').click();
    await page.keyboard.press('ControlOrMeta+s');
    await until(() => sheet().includes('核对42'), 'Excel save');
    assert.match(sheet(), /<c r="A1"[^>]*>.*核对42/);
    assert.equal(await input().inputValue(), draft);
    await frames('excel');
  });

  await step('A5 · ' + mode + '新建 PPTX、写入、撤销、重做和保存', async () => {
    await control('添加标签页').click();
    await newFile(await artifactUI.guide(main, enabled ? native() : main), '新建演示文稿');
    await page.getByRole('listbox', { name: '幻灯片列表' }).waitFor({ timeout: 20_000 });
    await checkSplit();
    const note = '交付回顾42';
    await setTitle(page, note);
    await control('撤销').click();
    await page.getByText(note, { exact: true }).last().waitFor({ state: 'hidden' });
    await until(() => control('重做').isEnabled(), 'PowerPoint redo');
    await control('重做').click();
    await page.getByText(note, { exact: true }).last().waitFor();
    await page.keyboard.press('ControlOrMeta+s');
    await until(() => slides().includes(note), 'PowerPoint save');
    await frames('ppt');
    await control(names.excel).click();
    await until(() => control('撤销').isEnabled(), 'Excel undo after switch');
    await control('撤销').click();
    await page.keyboard.press('ControlOrMeta+s');
    await until(() => !sheet().includes('核对42'), 'undo saved after tab switch');
    await control('重做').click();
    await page.keyboard.press('ControlOrMeta+s');
    await until(() => sheet().includes('核对42'), 'redo after switch');
    await control(names.ppt).click();
    await page.getByText(note, { exact: true }).last().waitFor();
    assert.equal(model.calls.length, baseline + 1);
    assert.equal(await input().inputValue(), draft);
  });

  const invoke = async (tool, args) => {
    const before = model.calls.length;
    const prompt = 'WB 编辑 ' + tool + ' ' + before;
    model.reply(prompt, { tool, args });
    await send(prompt);
    await until(() => model.calls.length >= before + 2, tool);
    await completed();
    const response = model.calls.at(-1).messages.at(-1);
    assert.equal(model.calls.length, before + 2);
    assert.equal(response.type, 'function_call_output');
    return response.output;
  };
  const office = async (name, action, args = {}) => {
    const tool = 'mcp__lobster-' + name + '__' + name + '_' + action;
    assert(model.calls.at(-1).tools.some(t => t.name === tool), tool + ' is registered');
    return invoke(tool, { path: file(name), ...args });
  };
  const read = async name => JSON.parse(await office(name, 'read'));
  const edit = async (name, current, edits) => {
    const output = await office(name, 'edit', { expectedRevision: current.revision, edits });
    const updated = JSON.parse(output);
    assert(updated.revision > current.revision);
    assert.equal(updated.saved, true);
    return updated;
  };

  await step('A5 · ' + mode + '智能体读取选区、修改公式和标题、拒绝过期修改', async () => {
    await input().fill('');
    await invoke('lobster_enable_tools', { capabilities: ['excel', 'ppt', 'word'] });
    const workbook = await read('excel');
    const deck = await read('ppt');
    assert.equal(workbook.cells.A1, '核对42');
    assert.equal(workbook.selection.sheet, 'Sheet1');
    assert.equal(deck.slides[0].shapes[0].text, '交付回顾42');
    const formatBefore = readPart(file('excel'), 'xl/styles.xml');
    const layout = readPart(file('ppt'), 'ppt/slides/_rels/slide1.xml.rels');
    const updated = await edit('excel', workbook, [
      { type: 'set_values', sheet: 'Sheet1', range: 'B1', values: [[21]] },
      { type: 'set_formula', sheet: 'Sheet1', range: 'C1', formula: '=B1*2' },
    ]);
    assert.deepEqual(updated.cells['Sheet1!C1'], { value: 42, formula: '=B1*2' });
    await edit('ppt', deck, [
      { type: 'set_text', slide: 1, shapeId: deck.slides[0].shapes[0].shapeId, text: '智能体更新标题' },
    ]);
    assert.match(sheet(), /<f>B1\*2<\/f><v>42<\/v>/);
    assert(slides().includes('智能体更新标题'));
    assert.equal(readPart(file('excel'), 'xl/styles.xml'), formatBefore);
    assert.equal(readPart(file('ppt'), 'ppt/slides/_rels/slide1.xml.rels'), layout);
    const prior = fs.readFileSync(file('excel'));
    const stale = await office('excel', 'edit', {
      expectedRevision: workbook.revision, edits: [{ type: 'set_values', sheet: 'Sheet1', range: 'B1', values: [[101]] }],
    });
    assert.match(stale, /changed since revision/);
    assert(fs.readFileSync(file('excel')).equals(prior));
    await frames('agent-update');
    return { formula: '=B1*2', value: 42, conflictRejected: true, stylesAndLayoutPreserved: true };
  });

  await step('A5 · ' + mode + '智能体读取 Word 段落、就地保存和重开', async () => {
    await control('添加标签页').click();
    await newFile(await artifactUI.guide(main, enabled ? native() : main), '新建文档');
    const editor = await until(() => pages().find(p => p.url().includes('/word-panel.html')), 'Word editor');
    const area = editor.locator('.docx-pages:visible').first();
    await area.click({ position: { x: 91, y: 62 }, timeout: 20_000 });
    await editor.keyboard.insertText('交付初稿');
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => word().includes('交付初稿'), 'initial DOCX');
    const current = await read('word');
    assert.equal(current.paragraphs[0].text, '交付初稿');
    const style = readPart(file('word'), 'word/styles.xml');
    await edit('word', current, [{ type: 'set_text', paragraph: current.paragraphs[0].id, text: '交付定稿' }]);
    await until(() => word().includes('交付定稿'), 'updated DOCX');
    assert.equal(readPart(file('word'), 'word/styles.xml'), style);
    await until(async () => (await area.innerText()).includes('交付定稿'), 'Word update is visible');
    await capture(editor, 'agent-word');
    await checkSplit();
    await control('收起预览面板').click();
    const client = enabled ? await waitMounted(desktop, title) : main;
    await button(client, '打开预览面板').click();
    await control(names.word).click();
    await until(async () => (await area.innerText()).includes('交付定稿'), 'reopened DOCX');
    await control(names.ppt).click();
    await page.getByText('智能体更新标题', { exact: true }).last().waitFor();
    await control(names.excel).click();
    await page.getByRole('tab', { name: 'Sheet1' }).waitFor();
    await checkSplit();
    assert.equal(model.calls.length - baseline, 17);
    for (const name of Object.values(names)) {
      await control(name).click();
      if (enabled) {
        await artifactUI.closeTab(control(name));
        await control(name).waitFor({ state: 'hidden' });
        continue;
      }
      await control(name).hover();
      const close = page.getByRole('button', { name: '关闭标签页', exact: true });
      const tabIndex = await control(name).evaluate(element => {
        const items = [...document.querySelectorAll('button')].filter(el => /\.(xlsx|pptx|docx)$/.test(el.innerText.trim()));
        return items.indexOf(element);
      });
      await close.nth(Math.max(0, tabIndex)).click();
      await control(name).waitFor({ state: 'hidden' });
    }
    if (enabled) await waitMounted(desktop, title);
    assert.equal(model.calls.length - baseline, 17);
    return { calls: 17, files: 3 };
  });
}

module.exports = { verifyOffice, newFile, fillCell, setTitle, names };
