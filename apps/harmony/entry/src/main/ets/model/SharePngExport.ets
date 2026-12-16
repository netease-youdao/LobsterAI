import { zlib } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { pngChunk, pngHeader, shareScanlines, ShareExportGeometry } from './ShareExportGeometry';

async function writeBytes(fd:number, bytes:Uint8Array):Promise<void> {
  let buffer = bytes.buffer as ArrayBuffer;
  while (buffer.byteLength > 0) {
    const count = await fileIo.write(fd,buffer);
    if (count <= 0) throw new Error('PNG write failed');
    if (count === buffer.byteLength) return;
    buffer = buffer.slice(count);
  }
}

// One zlib stream for the entire PNG. Only the current Web snapshot and two small
// scanline buffers are live, including when the output is tens of thousands of rows tall.
export async function writeSharePng(fd:number, geometry:ShareExportGeometry,
  capture:(top:number)=>Promise<image.PixelMap>):Promise<void> {
  // Encode only document rows. Every snapshot includes a non-exportable frame marker.
  const width = geometry.pixelWidth;
  const band = 96;
  const raw = new Uint8Array(width * band * 4);
  const rows = new Uint8Array((width * 4 + 1) * band);
  const compressed = new Uint8Array(65536);
  const zip = await zlib.createZip();
  await writeBytes(fd,pngHeader(width,geometry.pixelHeight));
  await zip.deflateInit({},zlib.CompressLevel.COMPRESS_LEVEL_DEFAULT_COMPRESSION);
  try {
    for (let top = 0; top < geometry.height; top += geometry.viewportHeight) {
      const pixels = await capture(top);
      try {
        const height = Math.min(geometry.viewportHeight,geometry.height - top) * geometry.scale;
        for (let y = 0; y < height; y += band) {
          const count = Math.min(band,height - y);
          await pixels.readPixels({pixels:raw.buffer,offset:0,stride:width * 4,
            region:{x:0,y:y,size:{width:width,height:count}}});
          const length = shareScanlines(raw,rows,width,count);
          const last = top * geometry.scale + y + count === geometry.pixelHeight;
          // Omitting nextIn on subsequent calls retains zlib's advanced input cursor.
          let stream:zlib.ZStream = {nextIn:rows.buffer,availableIn:length};
          while (true) {
            stream.nextOut = compressed.buffer as ArrayBuffer;
            stream.availableOut = compressed.length;
            const status = await zip.deflate(stream,last ? zlib.CompressFlushMode.FINISH : zlib.CompressFlushMode.NO_FLUSH);
            const state = await zip.getZStream();
            const size = compressed.length - (state.availableOut ?? compressed.length);
            if (size > 0) await writeBytes(fd,pngChunk('IDAT',compressed.subarray(0,size)));
            if (last ? status === zlib.ReturnStatus.STREAM_END : state.availableIn === 0) break;
            if (status !== zlib.ReturnStatus.OK || !size) throw new Error('PNG compression failed');
            stream = {};
          }
        }
      } finally { await pixels.release(); }
    }
    await writeBytes(fd,pngChunk('IEND',new Uint8Array(0)));
  } finally {
    // An interrupted stream can return DATA_ERROR after freeing its native state.
    await zip.deflateEnd({}).catch(() => {});
  }
}
