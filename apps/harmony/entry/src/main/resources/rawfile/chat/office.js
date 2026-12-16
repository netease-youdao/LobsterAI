'use strict';
// This reader is intentionally passive. Do not evaluate formulas, navigate package
// links or insert document markup in the page. All displayed text uses textContent.
const parts = new Map();
const chunks = [];
const main = document.querySelector('main');
const tabs = document.querySelector('nav');
let warning = false;
const cellLimit = 60000;
let xmlTags = 0, renderedNodes = 0, textLength = 0;
function storePart(path) {
  parts.set(path, chunks.join(''));
  chunks.length = 0;
}
function append(parent, tag, content) {
  if (++renderedNodes > 200000) throw new Error('Too many nodes');
  textLength += String(content ?? '').length;
  if (textLength > 12*1024*1024) throw new Error('Too much repeated text');
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  parent.appendChild(node);
  return node;
}
function xml(path) {
  const source = parts.get(path);
  if (!source || !/\.(?:rels|xml)$/i.test(path) || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Invalid package part');
  // Limit the DOM overhead of repetitive or repeatedly referenced XML.
  for (let i=0; i<source.length; i++) {
    if (source[i] === '<' && ++xmlTags > 550000) throw new Error('XML too complex');
  }
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Malformed package XML');
  return doc;
}
const all = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
const first = (node, name) => node?.getElementsByTagNameNS('*', name)[0];
const attr = (node, name) => node?.getAttribute(name) || node?.getAttribute('w:' + name);
function links(path) {
  const rels = new Map();
  const file = path.replace(/([^/]+)$/, '_rels/$1.rels');
  if (parts.has(file)) {
    for (const rel of all(xml(file), 'Relationship')) {
      if (attr(rel,'TargetMode') === 'External') continue;
      const raw = attr(rel,'Target');
      if (!raw || raw.length > 1024 || /^[a-z]+:|^\/\//i.test(raw)) continue;
      const target = new URL(raw, 'https://office.invalid/' + path);
      if (target.origin !== 'https://office.invalid') continue;
      const key = decodeURIComponent(target.pathname.slice(1));
      if (parts.has(key)) rels.set(attr(rel,'Id'), key);
    }
  }
  return rels;
}

function parseCsv(source) {
  source = source.replace(/^\uFEFF/, '');
  let current = '', row = [], quoted = false, count = 0;
  const rows = [];
  function field() {
    if (++count > cellLimit) throw new Error('Use plain text');
    row.push(current);
    current = '';
  }
  for (let i=0; i<source.length; i++) {
    const c = source[i];
    if (c === '"' && (quoted || !current)) {
      if (quoted && source[i+1] === '"') { current += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ',') field();
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (c === '\r' && source[i+1] === '\n') i++;
      field();
      rows.push(row);
      row = [];
    } else current += c;
  }
  if (quoted) throw new Error('Unterminated CSV field');
  if (row.length || current) { field(); rows.push(row); }
  return rows;
}
function columnLabel(n) {
  let result = '';
  while (n > 0) {
    result = String.fromCharCode(65 + ((n-1) % 26)) + result;
    n = Math.floor((n-1) / 26);
  }
  return result;
}
function columnNumber(ref) {
  let n = 0;
  for (const c of ref.match(/^[A-Z]+/)?.[0] || '') n = n * 26 + c.charCodeAt(0) - 64;
  return n;
}
// Size columns in logical pixels without fitting a wide sheet to the viewport.
// Prefer the workbook width, but keep dates and ordinary CJK labels legible.
function columnWidths(rows, columns, preferred) {
  const widths = Array.from({length:columns}, (_,i) => Math.max(112,preferred[i] || 0));
  for (const row of rows) {
    if (!row) continue;
    row.forEach((value,c) => {
      if (!value || widths[c] >= 320) return;
      let width = 24;
      for (const ch of value.slice(0,80)) {
        if (ch === '\n' || ch === '\r') width = 24;
        else width += ch.charCodeAt(0) < 128 ? 9 : 16;
        widths[c] = Math.min(320,Math.max(widths[c],width));
        if (width >= 320) break;
      }
    });
  }
  return widths;
}
function grid(rows,preferred = [],uncached = new Set()) {
  const columns = rows.reduce((max,row) => Math.max(max,row.length),1);
  if (columns > 1024 || rows.length * columns > cellLimit) throw new Error('Oversized grid');
  main.replaceChildren();
  renderedNodes = 0;
  textLength = 0;
  const table = append(main, 'table');
  table.className = 'grid';
  const widths = [Math.max(44,20+String(rows.length).length*9), ...columnWidths(rows,columns,preferred)];
  table.style.width = widths.reduce((a,b) => a+b,0) + 'px';
  const group = append(table,'colgroup');
  for (const width of widths) append(group,'col').style.width = width+'px';
  const header = append(append(table, 'thead'), 'tr');
  append(header, 'th');
  for (let c=1; c<=columns; c++) append(header, 'th', columnLabel(c));
  const body = append(table, 'tbody');
  for (let i=0; i<rows.length; i++) {
    const row = append(body,'tr');
    append(row,'th', i+1);
    for (let c=0; c<columns; c++) {
      const value = rows[i]?.[c];
      const cell = append(row,'td',value);
      if (uncached.has(i*1024+c)) cell.className = 'formula';
      else if (value && value.length < 64 && /^[+-]?[$€£¥￥]?[\d,]+(?:\.\d+)?%?$/.test(value)) cell.className = 'number';
    }
  }
}
const builtInFormats = {
  1:'0', 2:'0.00', 3:'#,##0', 4:'#,##0.00', 5:'$#,##0', 6:'$#,##0', 7:'$#,##0.00', 8:'$#,##0.00',
  9:'0%', 10:'0.00%', 14:'yyyy-mm-dd', 15:'yyyy-mm-dd', 16:'mm-dd', 17:'yyyy-mm',
  18:'h:mm AM/PM', 19:'h:mm:ss AM/PM', 20:'hh:mm', 21:'hh:mm:ss', 22:'yyyy-mm-dd hh:mm',
  37:'#,##0;(#,##0)', 38:'#,##0;(#,##0)', 39:'#,##0.00;(#,##0.00)', 40:'#,##0.00;(#,##0.00)',
  45:'mm:ss', 46:'[h]:mm:ss'
};
function dateText(value,code,date1904) {
  if (value < 0 || value > 2958465) return null;
  const days = Math.floor(value);
  // Excel's 1900 date system contains the fictitious 1900-02-29 at serial 60.
  const epoch = date1904 ? Date.UTC(1904,0,1) : Date.UTC(1899,11,days < 60 ? 31 : 30);
  const date = new Date(epoch + days*86400000);
  const year = date.getUTCFullYear(), month = date.getUTCMonth()+1;
  const day = !date1904 && days === 60 ? 29 : date.getUTCDate();
  const seconds = Math.round((value-days)*86400) % 86400;
  const hour = Math.floor(seconds/3600), minute = Math.floor(seconds/60)%60;
  const twelveHour = /am\/pm/i.test(code);
  let inTime = /^mm?:ss?/i.test(code);
  return code.replace(/am\/pm|\[h\]|y{2,4}|m{1,2}|d{1,2}|h{1,2}|s{1,2}/ig, token => {
    let result;
    switch (token.toLowerCase()[0]) {
      case 'a': return hour >= 12 ? 'PM' : 'AM';
      case 'y': result = token.length === 2 ? year%100 : year; break;
      case 'd': result = day; break;
      case 'm': result = inTime ? minute : month; break;
      case '[': inTime = true; return String(days*24+hour);
      case 'h': inTime = true; result = twelveHour ? (hour%12 || 12) : hour; break;
      case 's': result = seconds%60; break;
    }
    return String(result).padStart(token.length,'0');
  });
}
const numberFormats = new Map();
function numberText(value,code,date1904) {
  if (!code || code === 'General' || code === '@') return value;
  const n = Number(value);
  if (!Number.isFinite(n) || code.length > 128) return value;
  const [positive,negative] = code.split(';');
  const parentheses = n < 0 && negative?.includes('(') && negative.includes(')');
  const mask = positive.replace(/"([^"]*)"/g,'$1').replace(/\\/g,'')
    .replace(/^\[\$-[\da-f]+\]/i,'')
    .replace(/\[\$([$€£¥￥])-[\da-f]+\]/ig,'$1');
  if (/^[ymdhs :/.\-年月日时分秒\[\]]+(?: AM\/PM)?$/i.test(mask) &&
      /yy|d|h|ss/i.test(mask) && !/mmm|ddd/i.test(mask)) {
    const result = dateText(n,mask,date1904);
    if (result !== null) return result;
  }
  const match = /^([$€£¥￥]?)\s*([#,0]+)(?:\.(0{0,10})(#{0,10}))?(%?)$/.exec(mask);
  if (match) {
    const [,currency,integer,fixed='',optional='',percent] = match;
    if (Math.abs(n) < 1e21) {
      // Use decimal rounding (e.g. 1.005 → 1.01) and keep format objects
      // bounded even if a file supplies a different style for every cell.
      if (!numberFormats.has(mask)) {
        if (numberFormats.size === 64) numberFormats.delete(numberFormats.keys().next().value);
        numberFormats.set(mask,new Intl.NumberFormat('en-US',{
          style:percent ? 'percent' : 'decimal', useGrouping:integer.includes(','),
          minimumIntegerDigits:Math.max(1,Math.min(21,integer.replace(/[^0]/g,'').length)),
          minimumFractionDigits:fixed.length, maximumFractionDigits:fixed.length+optional.length
        }));
      }
      const formatted = currency + numberFormats.get(mask).format(Math.abs(n));
      return parentheses ? '('+formatted+')' : (n<0 ? '-' : '') + formatted;
    }
  }
  warning = true;
  return value;
}
function cellValue(cell, strings, styles, date1904, uncached, key) {
  const type = attr(cell,'t');
  const value = first(cell,'v')?.textContent || '';
  if (type === 'inlineStr') return all(cell,'t').map(t => t.textContent).join('');
  const formula = first(cell,'f');
  if (formula && value === '') {
    warning = true;
    uncached.add(key);
    return formula.textContent ? '=' + formula.textContent : '—';
  }
  if (type === 's') return strings[Number(value)] || '';
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  if (value && (!type || type === 'n')) return numberText(value,styles[Number(attr(cell,'s'))],date1904);
  return value;
}
function workbook() {
  const path = 'xl/workbook.xml';
  const rels = links(path);
  const strings = parts.has('xl/sharedStrings.xml') ? all(xml('xl/sharedStrings.xml'),'si')
    .map(si => all(si,'t').map(t => t.textContent).join('')) : [];
  const book = xml(path);
  const date1904 = ['1','true'].includes(attr(first(book,'workbookPr'),'date1904'));
  const active = Number(attr(first(book,'workbookView'),'activeTab'));
  const styleDoc = parts.has('xl/styles.xml') ? xml('xl/styles.xml') : null;
  const custom = new Map();
  if (styleDoc) for (const fmt of all(styleDoc,'numFmt')) {
    const code = attr(fmt,'formatCode');
    if (code && code.length <= 128) custom.set(Number(attr(fmt,'numFmtId')),code);
  }
  const formats = first(styleDoc,'cellXfs');
  const styles = formats ? Array.from(formats.children, n => {
    const id = Number(attr(n,'numFmtId'));
    return id ? custom.get(id) || builtInFormats[id] || '?' : '';
  }) : [];
  const sheets = [];
  let cells = 0;
  for (const [tabIndex,sheet] of all(book,'sheet').entries()) {
    if (['hidden','veryHidden'].includes(attr(sheet,'state'))) continue;
    const target = rels.get(attr(sheet,'r:id'));
    if (!target) { warning = true; continue; }
    const doc = xml(target);
    if (first(doc,'mergeCells') || first(doc,'drawing')) warning = true;
    const rows = [], preferred = [], uncached = new Set();
    let columns = 1;
    let spans = 0;
    for (const col of all(doc,'col')) {
      const from = Number(attr(col,'min')), to = Math.min(1024,Number(attr(col,'max')));
      const width = Number(attr(col,'width'));
      if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < from || !(width > 0)) continue;
      spans += to-from+1;
      if (spans > 4096) throw new Error('Too many column definitions');
      for (let j=from-1; j<to; j++) preferred[j] = Math.min(320,Math.round(width*8+8));
    }
    let totalText = 0;
    const data = first(doc,'sheetData');
    if (!data) throw new Error('Missing worksheet data');
    for (const row of data.children) {
      if (row.localName !== 'row') continue;
      const index = Number(attr(row,'r')) || rows.length+1;
      if (!Number.isInteger(index) || index < 1 || index > cellLimit) throw new Error('Invalid row');
      const values = [];
      for (const cell of row.children) {
        if (cell.localName !== 'c') continue;
        const column = columnNumber(attr(cell,'r') || '') || values.length+1;
        if (column > 1024) throw new Error('Invalid column');
        values[column-1] = cellValue(cell,strings,styles,date1904,uncached,(index-1)*1024+column-1);
        totalText += values[column-1].length;
        if (totalText > 10*1024*1024) throw new Error('Oversized worksheet');
      }
      rows[index-1] = values;
      columns = Math.max(columns, values.length);
      if (cells + rows.length * columns > cellLimit) throw new Error('Oversized workbook');
    }
    cells += rows.length * columns;
    sheets.push({name:attr(sheet,'name'),rows,preferred,uncached,tabIndex,left:0,top:0});
    parts.delete(target);
  }
  if (!sheets.length) throw new Error('Missing sheet');
  let selected;
  function select(i) {
    if (selected === sheets[i]) return;
    if (selected) {
      selected.left = main.scrollLeft;
      selected.top = main.scrollTop;
    }
    selected = sheets[i];
    grid(selected.rows,selected.preferred,selected.uncached);
    main.scrollTo(selected.left,selected.top);
    Array.from(tabs.children).forEach((tab,j) => tab.setAttribute('aria-selected', String(i===j)));
    tabs.children[i]?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  if (sheets.length > 1) {
    tabs.setAttribute('role','tablist');
    sheets.forEach((sheet,i) => {
      const tab = append(tabs,'button',sheet.name);
      tab.setAttribute('role','tab');
      tab.addEventListener('click', () => select(i));
    });
  }
  select(Math.max(0,sheets.findIndex(s => s.tabIndex === active)));
}

function showImage(parent, ref, rels) {
  const data = parts.get(rels.get(attr(ref,'r:embed')));
  if (!data?.startsWith('data:image/')) { warning = true; return; }
  const img = append(parent,'img');
  img.src = data;
  return img;
}
function paragraph(parent, p, rels) {
  const style = attr(first(p,'pStyle'),'val');
  const tag = style === 'Title' || style === 'Heading1' ? 'h1' :
    style === 'Heading2' ? 'h2' : style === 'Heading3' ? 'h3' : 'p';
  const line = append(parent,tag);
  const alignment = attr(first(p,'jc'),'val');
  if (alignment === 'center' || alignment === 'right') line.style.textAlign = alignment;
  if (first(p,'numPr')) line.append('• ');
  for (const run of all(p,'r')) {
    const span = append(line,'span');
    const props = first(run,'rPr');
    if (first(props,'b') || attr(props,'b') === '1') span.style.fontWeight = 700;
    if (first(props,'i') || attr(props,'i') === '1') span.style.fontStyle = 'italic';
    if (first(props,'u')) span.style.textDecoration = 'underline';
    for (const node of run.children) {
      if (node.localName === 't') {
        const value = node.textContent;
        textLength += value.length;
        if (textLength > 12*1024*1024) throw new Error('Text too long');
        span.append(value);
      }
      if (node.localName === 'br') span.append('\n');
      if (node.localName === 'tab') span.append('\t');
      if (node.localName === 'drawing') showImage(span,first(node,'blip'),rels);
    }
  }
}
function documentTable(parent, node, rels) {
  const table = append(parent,'table');
  for (const tr of all(node,'tr')) {
    const row = append(table,'tr');
    for (const tc of tr.children) {
      if (tc.localName !== 'tc') continue;
      const cell = append(row,'td');
      for (const p of all(tc,'p')) paragraph(cell,p,rels);
    }
  }
}
function wordDocument() {
  const path = 'word/document.xml';
  const body = first(xml(path),'body');
  const rels = links(path);
  const article = append(main,'article');
  for (const node of body.children) {
    if (node.localName === 'p') paragraph(article,node,rels);
    else if (node.localName === 'tbl') documentTable(article,node,rels);
    else warning = true;
  }
  if (!article.textContent && !article.querySelector('img')) throw new Error('No viewable content');
}
function presentation() {
  const path = 'ppt/presentation.xml';
  const doc = xml(path);
  const rels = links(path);
  const size = first(doc,'sldSz');
  const w = Number(attr(size,'cx')) || 9144000;
  const h = Number(attr(size,'cy')) || 6858000;
  main.className = 'slides';
  warning = true; // Themes, animations and embedded objects are omitted.
  for (const id of all(doc,'sldId')) {
    const file = rels.get(attr(id,'r:id'));
    const tree = first(xml(file),'spTree');
    const refs = links(file);
    const layout = Array.from(refs.values()).find(s => s.startsWith('ppt/slideLayouts/'));
    const placeholders = layout ? all(xml(layout),'sp') : [];
    const page = append(main,'section');
    page.style.aspectRatio = w + ' / ' + h;
    for (const shape of tree.children) {
      if (!['sp','pic','graphicFrame'].includes(shape.localName)) continue;
      const type = attr(first(shape,'ph'),'type');
      const holder = placeholders.find(s => attr(first(s,'ph'),'type') === type);
      const box = first(shape,'xfrm') || first(holder,'xfrm');
      const offset = first(box,'off'), extent = first(box,'ext');
      const image = first(shape,'blip');
      const node = image ? showImage(page,image,refs) : append(page,'div');
      if (!node) continue;
      if (box) {
        node.style.left = (Number(attr(offset,'x'))*100/w)+'%';
        node.style.top = (Number(attr(offset,'y'))*100/h)+'%';
        node.style.width = (Number(attr(extent,'cx'))*100/w)+'%';
        node.style.height = (Number(attr(extent,'cy'))*100/h)+'%';
      } else node.style.position = 'relative';
      if (image) continue;
      if (type === 'title' || type === 'ctrTitle') {
        node.style.fontSize = '5cqw';
        node.style.fontWeight = 700;
      }
      if (type === 'ctrTitle' || type === 'subTitle') node.style.textAlign = 'center';
      if (first(shape,'tbl')) documentTable(node,first(shape,'tbl'),refs);
      else for (const p of all(shape,'p')) paragraph(node,p,refs);
    }
  }
  if (!main.textContent && !main.querySelector('img')) throw new Error('No viewable slide');
}
function render() {
  try {
    if (parts.has('csv')) grid(parseCsv(parts.get('csv')));
    else if (parts.has('xl/workbook.xml')) workbook();
    else if (parts.has('word/document.xml')) wordDocument();
    else if (parts.has('ppt/presentation.xml')) presentation();
    else return 0;
    return warning ? 2 : 1;
  } finally {
    parts.clear();
  }
}
