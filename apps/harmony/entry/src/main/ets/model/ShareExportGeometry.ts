export class ShareExportGeometry {
  readonly height:number;
  readonly scale:number;
  readonly pixelWidth:number;
  readonly pixelHeight:number;
  readonly viewportHeight:number;
  readonly captureHeight:number;

  constructor(height:number) {
    if (!Number.isInteger(height) || height <= 0) throw new Error('图片生成失败，请返回后重试。');
    if (height > 32000) throw new Error('内容较长，请返回减少选择后重试。');
    this.height = height;
    this.scale = height * 2 <= 32000 && 540 * height * 4 <= 24000000 ? 2 : 1;
    this.pixelWidth = 540 * this.scale;
    this.pixelHeight = height * this.scale;
    this.viewportHeight = Math.min(600,height);
    // A short card also needs proof that ArkWeb has painted its first frame.
    this.captureHeight = this.viewportHeight + 4;
  }
}

// PNG scanlines use filter 0 followed by straight RGBA. PixelMap.readPixels returns straight BGRA.
export function shareScanlines(bgra:Uint8Array, rows:Uint8Array, width:number, height:number):number {
  let src = 0;
  let dst = 0;
  for (let y = 0; y < height; y++) {
    rows[dst++] = 0;
    for (let x = 0; x < width; x++, src += 4) {
      rows[dst++] = bgra[src + 2];
      rows[dst++] = bgra[src + 1];
      rows[dst++] = bgra[src];
      rows[dst++] = bgra[src + 3];
    }
  }
  return dst;
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < crcTable.length; i++) {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  crcTable[i] = crc;
}

export function pngChunk(type:string, data:Uint8Array):Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0,data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data,8);
  let crc = 0xffffffff;
  for (let i = 4; i < chunk.length - 4; i++) crc = crcTable[(crc ^ chunk[i]) & 255] ^ (crc >>> 8);
  view.setUint32(chunk.length - 4,~crc);
  return chunk;
}

export function pngHeader(width:number, height:number):Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0,width);
  view.setUint32(4,height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const header = new Uint8Array(33);
  header.set([137,80,78,71,13,10,26,10]);
  header.set(pngChunk('IHDR',ihdr),8);
  return header;
}
