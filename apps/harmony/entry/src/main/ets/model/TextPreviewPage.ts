export const previewFullLimit = 2000000;
export const previewPageBytes = 32 * 1024;
const lookback = 1024;

export interface TextPreviewPage {
  text:string;
  index:number;
  count:number;
}

// Adjacent sections must choose the same split even when loaded out of order.
function boundary(bytes:Uint8Array, offset:number, encoding:string):number {
  if (encoding !== 'utf-8') {
    const high = encoding === 'utf-16le' ? offset - 1 : offset - 2;
    return (bytes[high] & 0xfc) === 0xd8 ? offset - 2 : offset;
  }
  for (let i = offset - 1; i >= offset - lookback; i--) {
    if (bytes[i] === 10) return i + 1;
  }
  let split = offset;
  while (split > offset - 3 && (bytes[split] & 0xc0) === 0x80) split--;
  return split;
}

export async function textPreviewPage(size:number, index:number, kind:string,
  read:(offset:number,length:number)=>Promise<Uint8Array>,
  decode:(bytes:Uint8Array,encoding:string)=>string):Promise<TextPreviewPage> {
  const paged = size > previewFullLimit;
  if (paged && !['text','markdown','csv'].includes(kind)) throw new Error('Cannot preview partial markup');
  const count = paged ? Math.ceil(size / previewPageBytes) : 1;
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('Invalid section');
  const start = index * previewPageBytes;
  const base = Math.max(0,start-lookback);
  const end = paged ? Math.min(size,start+previewPageBytes) : size;
  const length = Math.min(size,end+1) - base;
  const bytes = await read(base,length);
  const first = base === 0 ? bytes : await read(0,2);
  if (bytes.length !== length || first.length < Math.min(size,2)) throw new Error('Truncated file');
  let encoding = 'utf-8';
  if (first[0] === 255 && first[1] === 254) encoding = 'utf-16le';
  if (first[0] === 254 && first[1] === 255) encoding = 'utf-16be';
  const from = index > 0 ? boundary(bytes,start-base,encoding) : encoding === 'utf-8' ? 0 : 2;
  const until = end === size ? bytes.length : boundary(bytes,end-base,encoding);
  return {text:decode(bytes.subarray(from,until),encoding),index,count};
}
