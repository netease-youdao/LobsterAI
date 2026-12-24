'use strict';

const main = document.querySelector('main');

function reportFailure() {
  window.webkit.messageHandlers.officeFailed.postMessage(null);
}

async function renderWord(bytes) {
  await docx.renderAsync(bytes, main, undefined, {
    inWrapper: false,
    renderAltChunks: false,
    ignoreLastRenderedPageBreak: false,
  });
  const pages = main.querySelectorAll('section.docx');
  if (![...pages].some(page => page.textContent.trim() || page.querySelector('img, svg, table'))) {
    return reportFailure();
  }

  // Measure the page at paper width, including indented text and floating content in the margins.
  function fitPages() {
    const width = main.clientWidth - 12;
    if (width <= 0) return;
    for (const page of pages) page.style.transform = 'none';
    const layouts = Array.from(pages, page => {
      const paper = page.getBoundingClientRect();
      const contents = document.createRange();
      contents.selectNodeContents(page);
      const bounds = contents.getBoundingClientRect();
      const inset = Math.max(0, Math.min(bounds.left - paper.left, paper.right - bounds.right,
                                        paper.width * 0.12) - 20);
      const visibleWidth = paper.width - 2 * inset;
      const scale = Math.min(1, width / visibleWidth);
      return { page, scale, inset, width: visibleWidth * scale, height: paper.height * scale };
    });
    for (const layout of layouts) {
      const { page, scale, inset } = layout;
      page.style.transform = 'scale(' + scale + ') translateX(-' + inset + 'px)';
      page.parentElement.style.width = Math.ceil(layout.width) + 'px';
      page.parentElement.style.height = Math.ceil(layout.height) + 'px';
    }
  }
  const observer = new ResizeObserver(fitPages);
  for (const page of pages) {
    const frame = document.createElement('div');
    frame.className = 'page';
    page.replaceWith(frame);
    frame.append(page);
    observer.observe(page);
  }
  window.addEventListener('resize', fitPages);
  fitPages();
}

function themeColors(xml) {
  if (!xml) return [];
  const scheme = new DOMParser().parseFromString(xml, 'application/xml')
    .getElementsByTagNameNS('*', 'clrScheme')[0];
  if (!scheme) return [];
  const colors = new Map(Array.from(scheme.children, node => {
    const color = node.firstElementChild;
    return [node.localName, color?.getAttribute('lastClr') || color?.getAttribute('val')];
  }));
  return ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6',
    'hlink', 'folHlink'].map(name => colors.get(name));
}

function cssColor(color, theme) {
  const hex = color?.argb?.slice(-6) || theme[color?.theme];
  if (!hex || !/^[a-f0-9]{6}$/i.test(hex)) return '';
  if (!color.tint) return '#' + hex;
  const channels = hex.match(/../g).map(channel => {
    const value = parseInt(channel, 16);
    return Math.round(value + color.tint * (color.tint > 0 ? 255 - value : value));
  });
  return 'rgb(' + channels.join(',') + ')';
}

function renderCell(td, cell, theme, date1904) {
  // Use saved formula results, including zero and false. Never evaluate workbook code.
  const value = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  const numeric = typeof value === 'number' || value instanceof Date;
  if (numeric) {
    const serial = value instanceof Date ? value.getTime() / 86400000 + 25569 - (date1904 ? 1462 : 0) : value;
    td.textContent = SSF.format(cell.numFmt || 'General', serial, { date1904 });
    td.style.whiteSpace = 'nowrap';
  } else if (value == null && cell.formula) {
    td.textContent = '=' + cell.formula;
  } else if (typeof value === 'boolean') {
    td.textContent = value ? 'TRUE' : 'FALSE';
  } else {
    td.textContent = value?.error ?? cell.text;
  }
  const { font = {}, alignment = {}, fill, border = {} } = cell.style;
  if (font.size) td.style.fontSize = font.size + 'pt';
  if (font.bold) td.style.fontWeight = 'bold';
  if (font.italic) td.style.fontStyle = 'italic';
  if (font.underline) td.style.textDecoration = 'underline';
  if (font.color) td.style.color = cssColor(font.color, theme);
  if (fill?.pattern === 'solid') td.style.backgroundColor = cssColor(fill.fgColor, theme);
  td.style.textAlign = alignment.horizontal && alignment.horizontal !== 'general'
    ? alignment.horizontal : numeric ? 'right' : 'left';
  td.style.verticalAlign = alignment.vertical || 'bottom';
  for (const side of ['top', 'bottom', 'left', 'right']) {
    const edge = border[side];
    if (edge?.style) {
      const width = edge.style === 'medium' || edge.style === 'thick' ? 2 : 1;
      td.style.setProperty('border-' + side, width + 'px solid ' + (cssColor(edge.color, theme) || 'black'));
    }
  }
}

// Reject excessive sparse ranges and merges before ExcelJS materializes their cells.
async function checkSheet(entry) {
  const xml = await entry.async('string');
  let lastRow = 0;
  let lastColumn = 0;
  let mergeCount = 0;
  for (const match of xml.matchAll(/<(c|row|mergeCell)\s[^>]*?\b(?:r|ref)=["'](?:[A-Z]+\d+:)?([A-Z]*)(\d+)["']/g)) {
    let column = 0;
    for (const letter of match[2]) column = column * 26 + letter.charCodeAt(0) - 64;
    lastColumn = Math.max(lastColumn, column);
    lastRow = Math.max(lastRow, Number(match[3]));
    if (match[1] === 'mergeCell') mergeCount++;
    if (lastColumn > 512 || lastRow * Math.max(1, lastColumn) > 50000 || mergeCount > 2000) {
      throw new Error('Large worksheet');
    }
  }
}

function renderSheet(sheet, theme, date1904) {
  const table = document.createElement('table');
  const rows = sheet.rowCount;
  const cols = sheet.columnCount;
  if (rows * cols > 50000 || cols > 512) throw new Error('Large worksheet');
  const group = document.createElement('colgroup');
  let width = 0;
  for (let c = 1; c <= cols; c++) {
    const column = sheet.getColumn(c);
    if (column.hidden) continue;
    const pixels = Math.round((column.width || sheet.properties.defaultColWidth || 9) * 7);
    const col = document.createElement('col');
    col.style.width = pixels + 'px';
    group.append(col);
    width += pixels;
  }
  table.append(group);
  table.style.width = width + 'px';
  const spans = new Map();
  for (let r = 1; r <= rows; r++) {
    const row = sheet.getRow(r);
    if (row.hidden) continue;
    const tr = table.insertRow();
    tr.style.height = (row.height || sheet.properties.defaultRowHeight || 15) + 'pt';
    for (let c = 1; c <= cols; c++) {
      if (sheet.getColumn(c).hidden) continue;
      const cell = row.findCell(c);
      if (cell?.type === ExcelJS.ValueType.Merge) {
        const master = cell.master;
        const td = spans.get(master.address);
        if (!td) throw new Error('Hidden merge origin');
        if (master.row === r) td.colSpan++;
        if (master.col === c) td.rowSpan++;
        continue;
      }
      const td = tr.insertCell();
      if (!cell) continue;
      if (cell.isMerged) spans.set(cell.address, td);
      renderCell(td, cell, theme, date1904);
    }
  }
  return table;
}

async function renderExcel(bytes, archive) {
  for (const entry of archive.file(/^xl\/worksheets\/[^/]+\.xml$/i)) await checkSheet(entry);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const theme = themeColors(await archive.file('xl/theme/theme1.xml')?.async('string'));
  const sheets = book.worksheets.filter(sheet => sheet.state === 'visible');
  const active = book.worksheets[book.views?.[0]?.activeTab];
  if (!sheets.length) return reportFailure();
  document.body.className = 'workbook';
  const tabs = document.querySelector('nav');
  function show(sheet) {
    main.replaceChildren(renderSheet(sheet, theme, !!book.properties.date1904));
    main.scrollTo(0, 0);
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.textContent === sheet.name));
  }
  if (sheets.length > 1) {
    for (const sheet of sheets) {
      const button = document.createElement('button');
      button.textContent = sheet.name;
      button.onclick = () => {
        try { show(sheet); } catch { reportFailure(); }
      };
      tabs.append(button);
    }
  }
  show(sheets.includes(active) ? active : sheets[0]);
  tabs.querySelector('[aria-pressed=true]')?.scrollIntoView({ inline: 'nearest' });
}

async function render() {
  const bytes = await (await fetch('source')).arrayBuffer();
  const archive = await JSZip.loadAsync(bytes);
  const entries = Object.values(archive.files);
  if (entries.length > 2048) return reportFailure();
  let expanded = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    expanded += entry._data.uncompressedSize;
    if (!(expanded <= 64 * 1024 * 1024) || /^xl\/(drawings|charts|media)\//i.test(entry.name)) {
      return reportFailure();
    }
  }
  if (window.docx) await renderWord(bytes);
  else await renderExcel(bytes, archive);
}

render().catch(reportFailure);
