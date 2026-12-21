export function trimFeedbackText(value:string):string {
  const limit = 10000;
  if (value.length <= limit) return value;
  const before = value.charCodeAt(limit - 1);
  const after = value.charCodeAt(limit);
  const splitsPair = before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF;
  return value.slice(0,splitsPair ? limit - 1 : limit);
}

export interface FeedbackPhoto { bytes:ArrayBuffer; size:number; extension:string }
interface PhotoDimensions {width:number; height:number}
export function feedbackImageSize(width:number,height:number,limit:number):PhotoDimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1 || width*height>100000000) {
    throw new Error('图片读取失败，请重新选择');
  }
  let sample=1;
  while (Math.floor(Math.max(width,height)/sample)>limit) sample*=2;
  return {width:Math.max(1,Math.floor(width/sample)),height:Math.max(1,Math.floor(height/sample))};
}
const photoByteLimit = 5 * 1024 * 1024;

export async function readFeedbackPhoto(read:(buffer:ArrayBuffer)=>Promise<number>, current:()=>boolean):Promise<ArrayBuffer> {
  const buffer = new ArrayBuffer(64 * 1024);
  const chunks:Uint8Array[] = [];
  let size = 0;
  while (current()) {
    const count = await read(buffer);
    if (!current()) break;
    if (count === 0) {
      const result = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk,offset);
        offset += chunk.length;
      }
      return result.buffer;
    }
    size += count;
    if (size > photoByteLimit) throw new Error('单张图片不能超过 5 MB，请重新选择');
    chunks.push(new Uint8Array(buffer.slice(0,count)));
  }
  throw new Error('已取消');
}

export function validatePhoto(header: Uint8Array, size: number, existing: FeedbackPhoto[]): string {
  if (existing.length >= 10) { return '最多上传 10 张图片'; }
  if (!size || !header.length) { return '图片读取失败，请重新选择'; }
  if (size > photoByteLimit) { return '单张图片不能超过 5 MB，请重新选择'; }
  if (!feedbackPhotoExtension(header)) return '图片格式不支持，请选择 JPG、PNG、GIF 或 WebP 图片';
  return size + existing.reduce((total,item) => total + item.size,0) > 20 * 1024 * 1024 ?
    '图片附件过大，请减少图片后重试' : '';
}

export function feedbackPhotoExtension(header:Uint8Array):string {
  const ascii = (start:number,end:number):string => String.fromCharCode(...header.slice(start,end));
  if ([137,80,78,71,13,10,26,10].every((v,i) => header[i] === v)) return 'png';
  if (header[0] === 255 && header[1] === 216 && header[2] === 255) return 'jpg';
  if (['GIF87a','GIF89a'].includes(ascii(0,6))) return 'gif';
  if (ascii(0,4) === 'RIFF' && ascii(8,12) === 'WEBP') return 'webp';
  return '';
}

// Recheck the immutable submission against the actual multipart bytes, independently of picker state.
export function validateFeedbackSubmission(requestId:string,category:string,content:string,photos:FeedbackPhoto[]):void {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(requestId) ||
      !content.trim()) throw new Error('请填写反馈内容');
  if (content.length > 10000) throw new Error('反馈内容最多 10,000 字');
  if (!['issue','suggestion','ai_report'].includes(category)) throw new Error('提交失败，请稍后重试');
  if (photos.length > 10) throw new Error('最多上传 10 张图片');
  const checked:FeedbackPhoto[] = [];
  for (const photo of photos) {
    const size = photo.bytes.byteLength;
    const header = new Uint8Array(photo.bytes,0,Math.min(12,size));
    const error = validatePhoto(header,size,checked);
    if (error) throw new Error(error);
    if (feedbackPhotoExtension(header) !== photo.extension) throw new Error('图片格式不支持，请选择 JPG、PNG、GIF 或 WebP 图片');
    checked.push({bytes:photo.bytes,extension:photo.extension,size});
  }
}

interface FeedbackData { id?:bigint }
export interface FeedbackEnvelope { code?:bigint|string|number; data?:FeedbackData }

function responseCode(envelope?:FeedbackEnvelope):number {
  const rawCode = envelope?.code;
  return typeof rawCode === 'bigint' || typeof rawCode === 'number' ||
    (typeof rawCode === 'string' && /^[+-]?\d+$/.test(rawCode)) ? Number(rawCode) : NaN;
}

export function feedbackAuthRejected(status:number,envelope?:FeedbackEnvelope):boolean {
  return status === 401 || [401,40100,40101].includes(responseCode(envelope));
}

export function feedbackReceipt(status:number,envelope?:FeedbackEnvelope):string {
  const code = responseCode(envelope);
  if (feedbackAuthRejected(status,envelope)) throw new Error('登录已失效，请重新登录后提交');
  if (status === 429 || code === 50301) throw new Error('提交过于频繁，请稍后再试');
  const id = envelope?.data?.id;
  if (status < 200 || status >= 300 || code !== 0 || typeof id !== 'bigint' ||
      id <= BigInt(0) || id > BigInt('9223372036854775807')) throw new Error('提交失败，请稍后重试');
  return id.toString();
}
