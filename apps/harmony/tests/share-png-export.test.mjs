import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { crc32, createDeflate, inflateSync } from 'node:zlib';
import { once } from 'node:events';
import { pngChunk, pngHeader, shareScanlines, ShareExportGeometry } from '../entry/src/main/ets/model/ShareExportGeometry.ts';

test('Android export geometry at scale, strip and document boundaries', () => {
  for (const [height,scale] of [[1,2],[599,2],[600,2],[601,2],[8001,2],[11111,2],[11112,1],[16001,1],[32000,1]]) {
    const geometry = new ShareExportGeometry(height);
    assert.equal(geometry.pixelWidth,540 * scale);
    assert.equal(geometry.pixelHeight,height * scale);
    assert.equal(geometry.viewportHeight,Math.min(600,height));
    assert.equal(geometry.captureHeight,geometry.viewportHeight+4);
  }
  for (const height of [-1,0,NaN,Infinity,1.25,32001]) assert.throws(() => new ShareExportGeometry(height));
});

const source = readFileSync(new URL('../entry/src/main/ets/model/SharePngExport.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');

// Model the SDK's input/output cursors with Node's streaming zlib. The encoder,
// rectangle reads, partial file writes and container bytes are the production path.
function writer() {
  const output = [];
  const codec = createDeflate();
  let pending = Buffer.alloc(0);
  let availableOut = 0;
  let finalized = false;
  let ended = false;
  codec.on('data',bytes => { pending = Buffer.concat([pending,bytes]); });
  const zip = {
    deflateInit:async (_,level) => { assert.equal(level,-1); return 0; },
    async deflate(stream,flush) {
      if (stream.nextIn) {
        const input = Buffer.from(stream.nextIn,0,stream.availableIn);
        await new Promise((resolve,reject) => codec.write(input,error => error ? reject(error) : resolve()));
      }
      if (flush === 4 && !finalized) {
        const done = once(codec,'end');
        codec.end();
        await done;
        finalized = true;
      }
      const n = Math.min(stream.availableOut,pending.length);
      new Uint8Array(stream.nextOut).set(pending.subarray(0,n));
      pending = pending.subarray(n);
      availableOut = stream.availableOut - n;
      return finalized && !pending.length ? 1 : 0;
    },
    getZStream:async () => ({availableIn:0,availableOut}),
    deflateEnd:async () => { ended = true; codec.destroy(); }
  };
  const fileIo = {write:async (_,buffer) => {
    const n = Math.min(buffer.byteLength,16000);
    output.push(Buffer.from(buffer).subarray(0,n));
    return n;
  }};
  const write = runInNewContext(stripTypeScriptTypes(source) + '\nwriteSharePng',{
    pngChunk, pngHeader, shareScanlines, fileIo, zlib:{
      createZip:async () => zip, CompressLevel:{COMPRESS_LEVEL_DEFAULT_COMPRESSION:-1},
      CompressFlushMode:{NO_FLUSH:0,FINISH:4}, ReturnStatus:{OK:0,STREAM_END:1}
    }
  });
  return {write,output,ended:() => ended};
}

for (const size of [573,600,1201]) test('PNG round-trips every pixel and drops the frame marker, height '+size, async () => {
  const geometry = new ShareExportGeometry(size);
  const {pixelWidth:width,pixelHeight:height} = geometry;
  const expected = Buffer.alloc((width * 4 + 1) * height);
  // Incompressible content forces repeated output-buffer drains.
  let seed = 1;
  for (let y = 0; y < height; y++) {
    let i = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) {
      seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
      expected.writeUInt32LE(seed,i);
      i += 4;
    }
  }
  const png = writer();
  const tops = [];
  let live = 0;
  await png.write(1,geometry,async top => {
    assert.equal(live++,0);
    tops.push(top);
    return {
      async readPixels({pixels,region,stride}) {
        const dst = new Uint8Array(pixels);
        assert.equal(stride,width * 4);
        assert.equal(region.x,0);
        assert.equal(region.size.width,width);
        for (let y = 0; y < region.size.height; y++) {
          let src = (top * geometry.scale + region.y + y) * (stride + 1) + 1;
          for (let x = 0, i = y * stride; x < width; x++, src += 4, i += 4) {
            dst[i] = expected[src + 2]; dst[i + 1] = expected[src + 1];
            dst[i + 2] = expected[src]; dst[i + 3] = expected[src + 3];
          }
        }
      },
      release:async () => { live--; }
    };
  });
  assert.deepEqual(tops,size > 600 ? [0,600,1200] : [0]);
  assert.equal(live,0);
  assert.ok(png.ended());
  const bytes = Buffer.concat(png.output), data = [], types = [];
  assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
  for (let start = 8; start < bytes.length;) {
    const size = bytes.readUInt32BE(start);
    const end = start + 8 + size;
    const type = bytes.toString('ascii',start + 4,start + 8);
    types.push(type);
    assert.equal(bytes.readUInt32BE(end),crc32(bytes.subarray(start + 4,end)));
    if (type === 'IDAT') data.push(bytes.subarray(start + 8,end));
    start = end + 4;
  }
  assert.equal(types[0],'IHDR');
  assert.equal(types.at(-1),'IEND');
  assert.ok(data.length > 1 && types.length === data.length + 2);
  assert.equal(bytes.readUInt32BE(16),width);
  assert.equal(bytes.readUInt32BE(20),height);
  assert.equal(bytes[25],6);
  assert.deepEqual(inflateSync(Buffer.concat(data)),expected);
});

test('a failed strip read releases its snapshot and the compressor', async () => {
  const png = writer();
  let released = false;
  await assert.rejects(png.write(1,new ShareExportGeometry(601),async () => ({
    readPixels:async () => { throw new Error('cancelled'); },
    release:async () => { released = true; }
  })),/cancelled/);
  assert.ok(released && png.ended());
});

for (const [size,top] of [[573,0],[600,0],[32000,0],[32000,600]]) test('capture rejects a blank or stale ArkWeb frame at height '+size+' offset '+top, async () => {
  const component = readFileSync(new URL('../entry/src/main/ets/components/ConversationShare.ets',import.meta.url),'utf8');
  const method = component.slice(component.indexOf('  private async captureStrip('),component.indexOf('  private async generate('));
  const Capture = runInNewContext(stripTypeScriptTypes('class Capture {\n'+method+'}\nCapture'), {
    setTimeout: resolve => resolve(), Uint8Array
  });
  const geometry = new ShareExportGeometry(size);
  const capture = new Capture();
  capture.current = () => {};
  capture.web = {runJavaScript: async () => 1};
  let attempts = 0, releases = 0, alwaysBlank = false;
  capture.getUIContext = () => ({
    vp2px: value => value,
    getComponentSnapshot: () => ({get: async () => {
      const stale = attempts++ === 0;
      return {
        getImageInfo: async () => ({size:{width:geometry.pixelWidth,height:geometry.captureHeight * geometry.scale}}),
        readPixels: async ({pixels,region}) => {
          if (region.y === 0) {
            assert.equal(top,0);
            const header = new Uint8Array(pixels);
            header.fill(255);
            if (!alwaysBlank && attempts >= 3) {
              const color = size === 573 ? [239,205,171,255] : [58,50,48,255];
              for (let i = 0; i < 32; i++) header.set(color,i*4);
            }
            return;
          }
          assert.equal(region.y,(geometry.viewportHeight+2)*geometry.scale);
          new Uint8Array(pixels).set(stale && !top ? [255,255,255,255] : [173,48,stale || !top ? 32 : 56,255]);
        },
        release: async () => { releases++; }
      };
    }})
  });
  const current = await capture.captureStrip(1,geometry,top);
  // First the marker is stale, then a fresh marker accompanies a white header.
  assert.equal(attempts,top === 0 ? 3 : 2);
  assert.equal(releases,attempts-1);
  await current.release();
  assert.equal(releases,attempts);
  if (top === 0) {
    alwaysBlank = true;
    const before = attempts;
    await assert.rejects(capture.captureStrip(1,geometry,top),/Blank share header/);
    assert.equal(attempts-before,3);
    assert.equal(releases,attempts);
  }
});
