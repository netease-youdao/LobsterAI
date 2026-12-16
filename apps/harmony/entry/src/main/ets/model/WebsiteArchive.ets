import { fileIo } from '@kit.CoreFileKit';
import { zlib } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { Artifact } from './Artifacts';

const limit = 100 * 1024 * 1024;
const officeLimit = 32 * 1024 * 1024;
const types: Record<string,string> = {'css':'text/css', 'js':'text/javascript', 'mjs':'text/javascript','json':'application/json',
  'png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg','webp':'image/webp','gif':'image/gif','svg':'image/svg+xml','bmp':'image/bmp',
  'avif':'image/avif','woff':'font/woff','woff2':'font/woff2','ttf':'font/ttf','otf':'font/otf'};
export interface SiteResource { mime: string; bytes: ArrayBuffer; }
function check(valid: boolean): void { if (!valid) { throw new Error('Invalid website bundle'); } }

export async function openWebsite(path: string, file: Artifact): Promise<Map<string,SiteResource>> {
  return openArchive(path,file);
}

export function openOffice(path: string): Promise<Map<string,SiteResource>> {
  return openArchive(path);
}

// Read members by offset. No archive path is ever used as a filesystem destination.
async function openArchive(path: string, file?: Artifact): Promise<Map<string,SiteResource>> {
  const size = (await fileIo.stat(path)).size;
  check(size >= 22 && size <= (file ? limit : officeLimit));
  const buffer = new ArrayBuffer(size);
  const fd = await fileIo.open(path);
  try { check(await fileIo.read(fd.fd, buffer) === size); } finally { await fileIo.close(fd); }
  const view = new DataView(buffer);
  const u16 = (i: number): number => view.getUint16(i,true);
  const u32 = (i: number): number => view.getUint32(i,true);
  let end = size - 22;
  while (end >= Math.max(0,size-65557) && !(u32(end) === 0x06054b50 && end + 22 + u16(end+20) === size)) { end--; }
  check(end >= Math.max(0,size-65557) && u32(end+4) === 0);
  const count = u16(end+10);
  let cursor = u32(end+16);
  const directory = cursor;
  check(count >= 2 && count <= (file ? 500 : 4096) && count === u16(end+8) && cursor + u32(end+12) === end);
  const assets = new Map<string,SiteResource>();
  const paths = new Map<string,string>();
  const directories = new Set<string>();
  const entries = new Set<string>();
  const decoder = util.TextDecoder.create('utf-8', {fatal:true});
  const zip = await zlib.createZip();
  const checksum = await zlib.createChecksum();
  let total = 0;
  let compressedTotal = 0;
  for (let i=0; i<count; i++) {
    check(cursor + 46 <= end && u32(cursor) === 0x02014b50);
    const flags = u16(cursor+8), method = u16(cursor+10), crc = u32(cursor+16);
    const compressed = u32(cursor+20), length = u32(cursor+24), namesize = u16(cursor+28);
    const local = u32(cursor+42), mode = u32(cursor+38) >>> 28;
    const name = decoder.decodeToString(new Uint8Array(buffer,cursor+46,namesize));
    cursor += 46 + namesize + u16(cursor+30) + u16(cursor+32);
    check(cursor <= end && (flags & 1) === 0 && (method === 0 || method === 8) && [0,4,8].includes(mode));
    const dir = name.endsWith('/');
    const key = dir ? name.slice(0,-1) : name;
    check(key.length <= 4096 && !/[\\:\x00-\x1f\x7f-\x9f]/.test(key) && !entries.has(key));
    if (!file) check(key.length <= 512 && key.split('/').length <= 16);
    entries.add(key);
    let prefix = '';
    for (const part of key.split('/')) {
      check(!!part && part !== '.' && part !== '..');
      prefix = prefix ? prefix + '/' + part : part;
      const low = prefix.toLowerCase();
      check(!paths.has(low) || paths.get(low) === prefix);
      paths.set(low,prefix);
      if (prefix !== key || dir) { check(!assets.has(prefix)); directories.add(prefix); }
    }
    if (dir) { check(length === 0); continue; }
    check(!directories.has(key));
    total += length;
    if (!file) {
      compressedTotal += compressed;
      check(total <= officeLimit && compressedTotal <= directory);
      if (!/^(?:xl|word|ppt)\/.+\.(?:xml|rels|png|jpg|jpeg|gif|webp)$/i.test(key)) continue;
    }
    const mime = !file && /\.(xml|rels)$/i.test(key) ? 'application/xml' : key === file?.name ? 'text/html' : types[key.split('.').pop()!.toLowerCase()];
    check(typeof mime === 'string' && total <= limit && local+30 <= directory && u32(local) === 0x04034b50);
    const start = local + 30 + u16(local+26) + u16(local+28);
    check(start + compressed <= directory && u16(local+8) === method);
    if (!file) {
      check(u16(local+6) === flags && u16(local+26) === namesize);
      check(decoder.decodeToString(new Uint8Array(buffer,local+30,namesize)) === name);
    }
    const input = buffer.slice(start,start+compressed);
    let bytes: ArrayBuffer = input;
    if (method === 8) {
      const out = new ArrayBuffer(Math.max(1,length));
      const stream: zlib.ZStream = {};
      await zip.inflateInit2(stream,-15);
      try {
        stream.nextIn = input; stream.availableIn = compressed; stream.nextOut = out; stream.availableOut = out.byteLength;
        check(await zip.inflate(stream,zlib.CompressFlushMode.FINISH) === zlib.ReturnStatus.STREAM_END && (await zip.getZStream()).totalOut === length);
      } finally { await zip.inflateEnd(stream); }
      bytes = length ? out : out.slice(0,0);
    }
    check(bytes.byteLength === length && (await checksum.crc32(0,bytes) >>> 0) === crc);
    if (file && key === file.name) {
      check(length === Number(file.sizeBytes));
      const digest = cryptoFramework.createMd('SHA256');
      await digest.update({data:new Uint8Array(bytes)});
      check(Array.from<number>((await digest.digest()).data).map((n: number) => n.toString(16).padStart(2,'0')).join('') === file.sha256);
    }
    assets.set(key,{mime:mime,bytes:bytes});
  }
  check(cursor === end && (file ? assets.size >= 2 && assets.has(file.name ?? '') : assets.size > 0));
  return assets;
}
