import { image } from '@kit.ImageKit';
import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { InputMetadata, inputAssetPath, matchesInputFile } from './InputAttachment';
import { downloadOriginal, httpFileSource, OriginalVersion } from './ArtifactDownload';
import { ToolBlock } from './ToolCalls';

interface Envelope { data: InputMetadata }
// A remote binding scopes owner to the device and data generation. Only use
// accountOwner for account-level preferences and local diagnostic isolation.
export interface InputConnection { accountOwner?:string; maxReplyContentBytes?:number; replyContentChunkBytes?:number; origin:string; owner:string; mobileShortLabel?:string; supportsReadView?:boolean; supportsSessionReads?:boolean; headers:Record<string,string> }

export async function downloadInputFile(ctx:common.Context, connection:InputConnection, session:string,
  message:string, block:ToolBlock): Promise<string> {
  const asset = block.assetId ?? '';
  const request = http.createHttp();
  let metadata: InputMetadata;
  try {
    const result = await request.request(connection.origin + inputAssetPath(asset,session,message,false),
      {header:connection.headers,maxRedirects:0,usingCache:false,readTimeout:15000,expectDataType:http.HttpDataType.STRING});
    if (result.responseCode !== 200) { throw new Error('附件信息获取失败'); }
    metadata = (JSON.parse(result.result as string) as Envelope).data;
    if (!metadata || !matchesInputFile(block,metadata)) { throw new Error('历史附件信息不完整，请刷新会话后重试'); }
  } finally { request.destroy(); }
  const file: OriginalVersion = {environment:connection.origin,owner:connection.owner,session:session,id:asset,
    inputMessage:message,version:metadata.version,name:metadata.fileName,mime:metadata.mimeType,
    size:Number(metadata.sizeBytes),sha256:metadata.sha256};
  const url = connection.origin + inputAssetPath(asset,session,message,true);
  return downloadOriginal(ctx,httpFileSource(file,url,connection.headers),() => {});
}

export async function downloadInputImage(connection:InputConnection, session:string, message:string,
  asset:string,maxSide:number = 2048): Promise<image.PixelMap> {
  const url = connection.origin + inputAssetPath(asset,session,message,true);
  const limit = 12 * 1024 * 1024;
  const headers: Record<string,string> = {};
  Object.keys(connection.headers).forEach((k:string) => { headers[k] = connection.headers[k]; });
  headers['Accept'] = 'application/octet-stream';
  const request = http.createHttp();
  try {
    const response = await request.request(url,{header:headers,maxRedirects:0,maxLimit:limit,usingCache:false,
      connectTimeout:20000,readTimeout:30000,expectDataType:http.HttpDataType.ARRAY_BUFFER});
    const data = response.result as ArrayBuffer;
    if (response.responseCode < 200 || response.responseCode >= 300 || !data.byteLength || data.byteLength > limit) {
      throw new Error('图片预览下载失败');
    }
    const source = image.createImageSource(data);
    try {
      const size = (await source.getImageInfo()).size;
      const ratio = Math.min(1,maxSide / Math.max(size.width,size.height));
      return await source.createPixelMap({desiredSize:{width:Math.max(1,Math.round(size.width * ratio)),
        height:Math.max(1,Math.round(size.height * ratio))}});
    } finally { await source.release(); }
  } finally { request.destroy(); }
}
