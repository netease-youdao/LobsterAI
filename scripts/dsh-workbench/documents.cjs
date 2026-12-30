const assert = require('node:assert/strict');
const artifactUI = require('./artifact-ui.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { unzipSync, zipSync, strToU8, strFromU8 } = require('fflate');
const XLSX = require('xlsx');
const { until } = require('./desktop.cjs');
const { currentTask, waitMounted, session, button } = require('./sessions.cjs');
const { readPart } = require('./office.cjs');
const { fillCell } = require('./office-live.cjs');

async function verifyDocuments({ desktop, profile, model, step, capture }) {
  const { page, native, input, pages, send } = desktop;
  const prior = 'WB 普通任务';
  const title = 'WB 交付文件';
  const note = '跨会话草稿';
  const ledger = path.join(profile.cwd, 'ledger.xlsx');
  const protectedFile = path.join(profile.cwd, 'readonly.xlsx');
  const sheetXml = 'xl/worksheets/sheet1.xml';
  const wordXml = 'word/document.xml';
  const rows = 5000;
  const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: rows }, (_, n) =>
    ['序号' + n, n, n * 3, n % 7, n * 10, n * 5, '复核', { t: 'n', v: n * 4, f: 'B' + (n + 1) + '+C' + (n + 1) }]));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '核对');
  const formula = "'核对'!H5000+1";
  const archive = XLSX.utils.aoa_to_sheet([
    ['保留工作表'],
    ['跨表复核', { t: 'n', v: 19997, f: formula }],
  ]);
  archive['!merges'] = [XLSX.utils.decode_range('A1:B1')];
  sheet['!autofilter'] = { ref: 'A1:H5000' };
  XLSX.utils.book_append_sheet(workbook, archive, '存档');
  const parts = unzipSync(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const pane = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
  parts[sheetXml] = strToU8(strFromU8(parts[sheetXml]).replace('<sheetView workbookViewId="0"/>',
    '<sheetView workbookViewId="0">' + pane + '</sheetView>'));
  assert(strFromU8(parts[sheetXml]).includes(pane));
  fs.writeFileSync(ledger, zipSync(parts));
  const guarded = zipSync({ ...unzipSync(fs.readFileSync(ledger)), 'xl/vbaProject.bin': strToU8('inert-attachment') });
  fs.writeFileSync(protectedFile, guarded);
  const blank = await page.evaluate(cwd => window.electron.artifact.createBlankDocument({
    cwd, baseName: 'review', kind: 'word',
  }), profile.cwd);
  assert(blank.success, blank.error);
  const word = blank.filePath;
  const doc = unzipSync(fs.readFileSync(word));
  const text = Array.from({ length: 120 }, (_, n) =>
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/></w:rPr>'
    + '<w:t>客户报告 ' + n + '</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>对照本月交付记录核实进度，检查字体、分节与分页。' + n + '</w:t></w:r></w:p>').join('');
  const table = '<w:p><w:r><w:rPr><w:b/><w:i/><w:rFonts w:ascii="Arial" w:eastAsia="宋体"/></w:rPr>'
    + '<w:t>表 1 · Quarterly review</w:t></w:r></w:p>'
    + '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>'
    + '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
    + [['区域', '完成率'], ['华东', '97.6%'], ['华北', '98.3%']].map(row => '<w:tr>'
      + row.map(cell => '<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>'
        + '<w:p><w:r><w:t>' + cell + '</w:t></w:r></w:p></w:tc>').join('') + '</w:tr>').join('')
    + '</w:tbl><w:p/>';
  doc[wordXml] = strToU8(strFromU8(doc[wordXml]).replace('<w:p/>', text + table));
  fs.writeFileSync(word, zipSync(doc));
  const submit = async message => {
    await send(message);
    await until(() => currentTask(desktop, message)?.status === 'completed', message);
    await waitMounted(desktop, message);
  };
  const link = file => native().getByText(path.basename(file), { exact: true }).first();
  const switchBack = async file => {
    await session(page, prior).click();
    await waitMounted(desktop, prior);
    assert.equal(await artifactUI.title(native(), path.basename(file)).count(), 0);
    await session(page, title).click();
    await waitMounted(desktop, title);
    const tab = artifactUI.title(native(), path.basename(file)).first();
    if (!await tab.isVisible()) await link(file).click();
    await tab.waitFor();
    assert.equal(await input().inputValue(), note);
    assert.equal(model.calls.length, 2);
  };
  await step('A5 · 四万单元格工作簿跨会话编辑和撤销，核对尾行公式和工作表', async () => {
    await submit(prior);
    await button(page.getByRole('complementary'), '新建任务').first().click();
    const text = [ledger, word, protectedFile].map(file => '[' + path.basename(file) + '](' + file + ')').join('\n\n');
    model.reply('', { text });
    await submit(title);
    await input().fill(note);
    await link(ledger).click();
    const editor = await artifactUI.surface(page, '[data-artifact-tab-body]');
    const tab = editor.getByRole('tab', { name: '核对' });
    await tab.waitFor({ timeout: 30_000 });
    await fillCell(editor, '检查通过');
    await editor.keyboard.press('ControlOrMeta+s');
    const saved = () => readPart(ledger, sheetXml).includes('检查通过');
    await until(saved, 'save workbook');
    await switchBack(ledger);
    await tab.waitFor();
    await button(editor, '撤销').first().click();
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => !saved(), 'undo after task switch');
    await button(editor, '重做').first().click();
    await editor.keyboard.press('ControlOrMeta+s');
    await until(saved, 'redo after task switch');
    const result = XLSX.readFile(ledger);
    assert.equal(result.Sheets['核对'].H5000.f, 'B5000+C5000');
    assert.equal(result.Sheets['存档'].A1.v, '保留工作表');
    assert.equal(result.Sheets['存档'].B2.f, formula);
    assert.deepEqual(result.Sheets['存档']['!merges'], archive['!merges']);
    assert.equal(result.Sheets['核对']['!autofilter'].ref, 'A1:H5000');
    const frozen = readPart(ledger, sheetXml).match(/<pane\s+[^>]+>/)?.[0] || '';
    assert.match(frozen, /state="frozen"/);
    assert.match(frozen, /ySplit="1"/);
    assert.match(frozen, /topLeftCell="A2"/);
    await capture(native(), 'large-sheet');
    return { rows, cells: rows * 8, formula, frozen, bytes: fs.statSync(ledger).size };
  });
  await step('A5 · 多页 DOCX 跨会话保留撤销和重做，核对字体与尾段', async () => {
    await link(word).click();
    const editor = await until(() => pages().find(p => p.url().includes('/word-panel.html')), 'Word surface');
    const area = editor.locator('.docx-pages:visible').first();
    await area.click({ position: { x: 95, y: 68 }, timeout: 30_000 });
    const append = '会话复核';
    await editor.keyboard.insertText(append);
    await editor.keyboard.press('ControlOrMeta+s');
    const saved = () => readPart(word, wordXml).includes(append);
    await until(saved, 'save document');
    await switchBack(word);
    await area.click({ position: { x: 95, y: 68 } });
    await editor.keyboard.press('ControlOrMeta+z');
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => !saved(), 'undo Word after switching sessions');
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await editor.keyboard.press('ControlOrMeta+s');
    await until(saved, 'redo Word after switching sessions');
    const xml = readPart(word, wordXml);
    assert(xml.includes('宋体') && xml.includes('客户报告 119'));
    const tableLayout = await page.evaluate(source => {
      const dom = new DOMParser().parseFromString(source, 'application/xml');
      const nodes = (parent, name) => Array.from(parent.getElementsByTagNameNS('*', name));
      const caption = nodes(dom, 'r').find(row => row.textContent.includes('Quarterly review'));
      return {
        rows: nodes(dom, 'tr').map(row => nodes(row, 'tc').map(cell => cell.textContent.trim())),
        bold: !!caption && !!nodes(caption, 'b').length, italic: !!caption && !!nodes(caption, 'i').length,
        latin: caption && nodes(caption, 'rFonts')[0]?.getAttribute('w:ascii'),
      };
    }, xml);
    assert.deepEqual(tableLayout, {
      rows: [['区域', '完成率'], ['华东', '97.6%'], ['华北', '98.3%']], bold: true, italic: true, latin: 'Arial',
    });
    // XML declarations and attribute order can change on serialization.
    const sameStyles = await page.evaluate(([before, after]) => {
      const parse = xml => new DOMParser().parseFromString(xml, 'application/xml').documentElement;
      return parse(before).isEqualNode(parse(after));
    }, [strFromU8(doc['word/styles.xml']), readPart(word, 'word/styles.xml')]);
    assert(sameStyles, 'Word styles and fonts changed');
    await capture(native(), 'long-document');
    return { bodyParagraphs: 240, tableLayout, bytes: fs.statSync(word).size };
  });
  await step('A5 · 含宏标记的工作簿只读展示，保存快捷键保护源文件', async () => {
    await link(protectedFile).click();
    const editor = await artifactUI.surface(page, '[data-artifact-tab-body]');
    await editor.getByText(/包含宏.*只读/).first().waitFor({ timeout: 30_000 });
    await editor.keyboard.press('ControlOrMeta+s');
    assert(fs.readFileSync(protectedFile).equals(guarded));
    await capture(native(), 'read-only');
  });
}
module.exports = { verifyDocuments };
