import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { IconCatalog, parseIconCatalog } from './ModelIconCatalog';

let scope = '';
let catalog:IconCatalog = {};
let pending:Promise<void> | undefined;
let lastAttempt = -60000;
let revision = 0;
const limit = 1048576;
export function currentModelIcons():IconCatalog { return catalog; }
function publish(next:IconCatalog):void {
  catalog = next;
  AppStorage.setOrCreate('modelBrandRevision',++revision);
}

export function loadModelIcons(ctx:common.Context):void {
  const environment = AppStorage.get<boolean>('testEnvironment') ? 'test' : 'prod';
  const file = ctx.cacheDir+'/model-icons-v1-'+environment+'.json';
  if (scope !== environment) {
    scope = environment;
    lastAttempt = -60000; pending = undefined;
    let saved:IconCatalog = {};
    try {
      if (fs.accessSync(file) && fs.statSync(file).size <= limit) saved = parseIconCatalog(fs.readTextSync(file));
    } catch (_) {}
    publish(saved);
  }
  const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
  if (pending || now-lastAttempt < 60000) return;
  lastAttempt = now;
  pending = refreshIcons(environment,file).finally(()=>{ if (scope === environment) pending = undefined; });
}

async function refreshIcons(environment:string,file:string):Promise<void> {
  const req = http.createHttp();
  try {
    const result = await req.request('https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/'+environment+'/models-by-id',{
      usingCache:false,maxRedirects:0,maxLimit:limit,connectTimeout:15000,readTimeout:15000,expectDataType:http.HttpDataType.STRING
    });
    if (result.responseCode !== 200 || scope !== environment) return;
    const raw = result.result as string;
    const parsed = parseIconCatalog(raw);
    publish(parsed);
    const output = fs.openSync(file+'.tmp',fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.WRITE_ONLY);
    try { fs.writeSync(output.fd,raw); } finally { fs.closeSync(output); }
    fs.renameSync(file+'.tmp',file);
  } catch (_) { /* Keep cached icons while the public catalog is unavailable. */ }
  finally { req.destroy(); }
}
