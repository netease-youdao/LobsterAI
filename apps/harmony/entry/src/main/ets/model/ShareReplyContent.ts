export interface ContentPointer { contentId:string; version:string; format:string; sha256:string; sizeBytes:string }
interface Metadata extends ContentPointer { messageId:string; blockId:string; chunkCount:number }
interface Chunk { index:number; text:string; sizeBytes:string; sha256:string }
interface ChunkPage { contentId:string; version:string; sha256:string; items:Chunk[]; nextCursor?:string }
export async function shareReplyText(ref:ContentPointer,session:string,message:string,block:string,budget:number,
  get:(path:string)=>Promise<string>,encode:(text:string)=>Uint8Array,digest:(bytes:Uint8Array)=>Promise<string>,chunkLimit:number = 32768):Promise<string> {
  const invalid = new Error('正文校验失败，请刷新会话后重试');
  if (![ref.contentId,ref.version].every(v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v)) ||
      !/^[1-9]\d{0,18}$/.test(ref.version) || BigInt(ref.version) > BigInt('9223372036854775807') ||
      !['text','markdown','json'].includes(ref.format) || !/^[0-9a-f]{64}$/.test(ref.sha256) ||
      typeof ref.sizeBytes !== 'string' || !/^(0|[1-9]\d*)$/.test(ref.sizeBytes) || !block) { throw invalid; }
  const size = Number(ref.sizeBytes);
  if (size > budget) { throw new Error('内容较长，请返回减少选择后重试。'); }
  const path = '/api/remote/v1/sessions/'+encodeURIComponent(session)+'/contents/'+encodeURIComponent(ref.contentId)+'/versions/'+encodeURIComponent(ref.version);
  const meta = JSON.parse(await get(path)) as Metadata;
  if (meta.messageId !== message || meta.blockId !== block || meta.contentId !== ref.contentId || meta.version !== ref.version ||
      meta.format !== ref.format || meta.sizeBytes !== ref.sizeBytes || meta.sha256 !== ref.sha256 || !Number.isInteger(meta.chunkCount) ||
      meta.chunkCount < 1 || meta.chunkCount > 1024 || size > meta.chunkCount*chunkLimit || (!size && meta.chunkCount !== 1)) { throw invalid; }
  const pieces = new Map<number,string>();
  const seen = new Set<string>();
  let cursor = '';
  let total = 0;
  do {
    const page = JSON.parse(await get(path+'/chunks'+(cursor ? '?cursor='+encodeURIComponent(cursor) : ''))) as ChunkPage;
    if (page.contentId !== ref.contentId || page.version !== ref.version || page.sha256 !== ref.sha256 ||
        !Array.isArray(page.items) || page.items.length > 4) { throw invalid; }
    for (const item of page.items) {
      if (typeof item.text !== 'string' || !Number.isInteger(item.index) || item.index < 0 || item.index >= meta.chunkCount) { throw invalid; }
      const bytes = encode(item.text);
      if (bytes.length > chunkLimit || item.sizeBytes !== String(bytes.length) || await digest(bytes) !== item.sha256) { throw invalid; }
      if (pieces.has(item.index)) { if (pieces.get(item.index) !== item.text) { throw invalid; } }
      else { total += bytes.length; if (total > size) { throw invalid; } pieces.set(item.index,item.text); }
    }
    cursor = page.nextCursor || '';
    if (cursor && (seen.has(cursor) || seen.size+1 >= meta.chunkCount)) { throw invalid; }
    seen.add(cursor);
  } while (cursor);
  if (pieces.size !== meta.chunkCount || total !== size) { throw invalid; }
  const result:string[] = [];
  for (let i=0;i<meta.chunkCount;i++) { result.push(pieces.get(i)!); }
  const text = result.join('');
  if (await digest(encode(text)) !== ref.sha256) { throw invalid; }
  return text;
}
