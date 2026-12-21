import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { InputConnection } from './RemoteInputFile';
import { shareReplyText } from './ShareReplyContent';
import { ReplyBlockRequest } from './ToolCalls';

function limit(value:number|undefined,hard:number):number {
  return value !== undefined && Number.isInteger(value) && value >= 0 ? Math.min(value,hard) : hard;
}
export async function replyDigest(bytes:Uint8Array):Promise<string> {
  const md = cryptoFramework.createMd('SHA256');
  await md.update({data:bytes});
  return Array.from<number>((await md.digest()).data).map(n => n.toString(16).padStart(2,'0')).join('');
}
export async function readReplyBlock(connection:InputConnection,item:ReplyBlockRequest,session:string,
  get:(path:string)=>Promise<string>):Promise<string> {
  const ref = item.block.contentRef;
  if (!ref || !item.block.blockId) throw new Error('消息引用无效');
  const encoder = new util.TextEncoder();
  return shareReplyText(ref,session,item.message,item.block.blockId,limit(connection.maxReplyContentBytes,16*1024*1024),
    get,(text:string) => encoder.encodeInto(text),replyDigest,limit(connection.replyContentChunkBytes,32768));
}
