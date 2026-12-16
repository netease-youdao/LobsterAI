import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { http } from '@kit.NetworkKit';
import { AvatarMapping, expertImageRef, expertManifest, expertMapping, restoreMapping } from './ExpertAvatarCatalog';

function digest(bytes:Uint8Array):string {
  const hash = cryptoFramework.createMd('SHA256');
  hash.updateSync({data:bytes});
  return Array.from<number>(hash.digestSync().data).map(n=>n.toString(16).padStart(2,'0')).join('');
}
function keyOf(url:string):string { return 'expert_url_v1_'+digest(new util.TextEncoder().encodeInto(url)); }
function now():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }
function decode(bytes:ArrayBuffer):string { return util.TextDecoder.create('utf-8',{fatal:true}).decodeToString(new Uint8Array(bytes)); }
async function get(url:string,limit:number,cache:boolean = false):Promise<ArrayBuffer> {
  const request = http.createHttp();
  try {
    const result = await request.request(url,{usingCache:cache,maxRedirects:0,maxLimit:limit,connectTimeout:15000,
      readTimeout:15000,expectDataType:http.HttpDataType.ARRAY_BUFFER});
    if (result.responseCode!==200 || !(result.result instanceof ArrayBuffer) || result.result.byteLength>limit)
      throw new Error('头像加载失败');
    return result.result;
  } finally { request.destroy(); }
}
export async function loadPublicIcon(url:string):Promise<image.PixelMap> {
  const source = image.createImageSource(await get(url,2*1024*1024,true));
  try {
    const info = await source.getImageInfo();
    const w = info.size.width, h = info.size.height, longest = Math.max(w,h);
    if (!['image/jpeg','image/webp','image/png'].includes(info.mimeType) || w<=0 || h<=0) throw new Error('头像格式无效');
    const scale = Math.min(1,256/longest);
    return await source.createPixelMap({desiredSize:{width:Math.max(1,Math.floor(w*scale)),height:Math.max(1,Math.floor(h*scale))}});
  } finally { await source.release(); }
}

export class ExpertAvatars {
  private mapping?:AvatarMapping;
  private jobs = new Map<string,Promise<image.PixelMap|undefined>>();
  private images = new Map<string,image.PixelMap>();
  private retry = new Map<string,number>();
  private refreshJob?:Promise<void>;
  private refreshAfter:number = 0;
  private missingAfter:number = 0;
  private readonly environment:string;
  private readonly indexFile:string;
  constructor(environment:string,indexFile:string) {
    this.environment=environment; this.indexFile=indexFile;
    try {
      if (fs.accessSync(indexFile) && fs.statSync(indexFile).size<=3*1024*1024)
        this.mapping = restoreMapping(fs.readTextSync(indexFile),keyOf);
    } catch (_) {}
  }
  private async refresh():Promise<void> {
    try {
      const manifest = expertManifest(decode(await get('https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/'+this.environment+'/expert-store',32768)));
      if (manifest.version!==this.mapping?.version || manifest.sha256!==this.mapping?.sha256) {
        const bytes = await get(manifest.catalogUrl,4*1024*1024);
        const next = expertMapping(decode(bytes),manifest,digest(new Uint8Array(bytes)),keyOf);
        this.mapping = next;
        AppStorage.setOrCreate('expertAvatarRevision',(AppStorage.get<number>('expertAvatarRevision') || 0)+1);
        const data = new util.TextEncoder().encodeInto(JSON.stringify(next));
        const file = fs.openSync(this.indexFile+'.tmp',fs.OpenMode.CREATE|fs.OpenMode.TRUNC|fs.OpenMode.WRITE_ONLY);
        try { if (fs.writeSync(file.fd,data.buffer)!==data.byteLength) throw new Error('头像缓存写入不完整'); }
        finally { fs.closeSync(file); }
        fs.renameSync(this.indexFile+'.tmp',this.indexFile);
      }
      this.refreshAfter = now()+300000;
    } catch (_) { this.refreshAfter = now()+30000; }
    finally { this.missingAfter = now()+30000; }
  }
  hasImageUrl(key:string):boolean {
    return !!this.mapping?.images[key];
  }

  async load(key:string):Promise<image.PixelMap|undefined> {
    if (!expertImageRef(key)) return undefined;
    if (!this.refreshJob && (now()>=this.refreshAfter || !this.mapping?.images[key] && now()>=this.missingAfter))
      this.refreshJob = this.refresh().finally(()=>{ this.refreshJob = undefined; });
    if (!this.mapping?.images[key]) await this.refreshJob;
    const url = this.mapping?.images[key];
    if (!url) return undefined;
    const cached = this.images.get(key);
    if (cached) { this.images.delete(key); this.images.set(key,cached); return cached; }
    if (now()<(this.retry.get(key) || 0)) return undefined;
    let job = this.jobs.get(key);
    if (!job) {
      job = loadPublicIcon(url).then((bitmap:image.PixelMap):image.PixelMap|undefined=>{
        if (this.mapping?.images[key]!==url) return undefined;
        this.images.set(key,bitmap);
        if (this.images.size>32) this.images.delete(Array.from(this.images.keys())[0]);
        this.retry.delete(key);
        return bitmap;
      }).catch(():undefined=>{ this.retry.set(key,now()+30000); return undefined; }).finally(()=>{ this.jobs.delete(key); });
      this.jobs.set(key,job);
    }
    return job;
  }
}

let active:ExpertAvatars|undefined;
let current:string = '';
export function expertAvatars(cacheDir:string):ExpertAvatars {
  const env = AppStorage.get<boolean>('testEnvironment') ? 'test' : 'prod';
  const path = cacheDir+'/expert-avatars-'+env+'.json';
  if (!active || current!==path) { active = new ExpertAvatars(env,path); current = path; }
  return active;
}
