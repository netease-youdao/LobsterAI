import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

import * as XLSX from 'xlsx';

import { readOfficeZip } from '../office/core/officeZip';

/** Construct a new workbook from scalar cell values. No links, names, macros, formulas or original archive parts are copied. */
function readonlyWorkbook(bytes: Buffer, legacy = false): Buffer {
  if (legacy) {
    if (bytes.length < 512 || bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1'
      || bytes.readUInt16LE(28) !== 0xfffe || ![9, 12].includes(bytes.readUInt16LE(30))) throw new Error('FILE_CONTENT_INVALID');
    const compound = XLSX.CFB.read(bytes, { type: 'buffer' });
    const stream = XLSX.CFB.find(compound, 'Workbook') || XLSX.CFB.find(compound, 'Book');
    if (!stream?.content?.length || compound.FileIndex.length > 2048) throw new Error('FILE_CONTENT_INVALID');
  } else {
    const pkg = readOfficeZip(bytes, { maxFileBytes: 32 * 1024 * 1024, maxExpandedBytes: 64 * 1024 * 1024, maxPartBytes: 16 * 1024 * 1024, maxParts: 2048 });
    if (!pkg.xml.has('xl/workbook.xml')) throw new Error('FILE_CONTENT_INVALID');
  }
  const source = XLSX.read(bytes, { type: 'buffer', cellFormula: false, cellHTML: false, cellDates: true, cellText: true });
  if (!source.SheetNames.length || source.SheetNames.length > 128) throw new Error('FILE_CONTENT_INVALID');
  const book = XLSX.utils.book_new();
  let remaining = 1_000_000;
  for (const name of source.SheetNames) {
    const from = source.Sheets[name], sheet = Object.create(null) as XLSX.WorkSheet;
    const bounds = from['!ref'];
    if (bounds) {
      const { s, e } = XLSX.utils.decode_range(bounds);
      const area = (e.r - s.r + 1) * (e.c - s.c + 1);
      if (!Number.isSafeInteger(area) || area < 1 || area > remaining) throw new Error('FILE_CONTENT_INVALID');
      remaining -= area;
      sheet['!ref'] = bounds;
    }
    for (const address of Object.keys(from)) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/u.test(address)) continue;
      const cell = from[address];
      if (cell.t === 'd' && cell.v instanceof Date && Number.isFinite(cell.v.getTime())) {
        sheet[address] = { t: 's', v: cell.w || cell.v.toISOString() };
      } else if (cell.t === 'b' && typeof cell.v === 'boolean' || cell.t === 'n' && Number.isFinite(cell.v)
        || cell.t === 's' && typeof cell.v === 'string' || cell.t === 'e' && Number.isInteger(cell.v)) {
        sheet[address] = { t: cell.t, v: cell.v };
      }
    }
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  book.Workbook = { Sheets: source.SheetNames.map((name, index) => ({ name, Hidden: source.Workbook?.Sheets?.[index]?.Hidden || 0 })) };
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer', compression: true });
}

function needsDesktopLayout(document: string, properties: string): boolean {
  const layout = /<w:(?:headerReference|footerReference|footnoteReference|endnoteReference|lastRenderedPageBreak)\b|\bTOC\b/u;
  return layout.test(document)
    || /<w:cols\b[^>]*w:num="(?:[2-9]|\d{2,})"/u.test(document)
    || document.indexOf('<w:sectPr') !== document.lastIndexOf('<w:sectPr')
    || /<Pages>\s*(?:[2-9]|\d{2,})\s*<\/Pages>/u.test(properties);
}

try {
  let accepted = true;
  const { source, target, sha256 } = workerData;
  const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 1 || size > 32 * 1024 * 1024) throw new Error('FILE_CONTENT_INVALID');
    bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = fs.readSync(fd, bytes, offset, size - offset, offset);
      if (!read) throw new Error('FILE_SOURCE_CHANGED');
      offset += read;
    }
  } finally { fs.closeSync(fd); }
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('FILE_SOURCE_CHANGED');
  if (workerData.preflightDocument) {
    const pkg = readOfficeZip(bytes, { maxFileBytes: 32 * 1024 * 1024, maxExpandedBytes: 64 * 1024 * 1024, maxPartBytes: 16 * 1024 * 1024, maxParts: 2048 });
    const entry = workerData.preflightDocument === '.docx' ? 'word/document.xml' : 'ppt/presentation.xml';
    const document = pkg.xml.get(entry);
    if (!document) throw new Error('FILE_CONTENT_INVALID');
    // Automatic paper pagination and section layout benefit from desktop rendering.
    if (workerData.complexOnly) accepted = needsDesktopLayout(document, pkg.xml.get('docProps/app.xml') ?? '');
  } else {
    fs.writeFileSync(target, readonlyWorkbook(bytes, workerData.legacy === true), { flag: 'wx', mode: 0o600 });
  }
  parentPort!.postMessage(accepted);
} catch { parentPort!.postMessage(false); }
