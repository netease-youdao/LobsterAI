import { serviceOrigin } from './ServiceEnvironment';
import { http } from '@kit.NetworkKit';
import { businessFormsConnection } from './BusinessFormsConnection';
import { parseCatalog, PriceCatalog, PricedModel } from './ModelPricing';

interface Envelope { code:number; data:Object }
export function pricingOrigin():string { return businessFormsConnection()?.origin ?? serviceOrigin(AppStorage.get<boolean>('testEnvironment') === true); }
async function request(preset:boolean):Promise<string> {
  const conn = businessFormsConnection();
  const origin = pricingOrigin();
  const headers:Record<string,string> = {'Accept':'application/json','Accept-Language':AppStorage.get<string>('appLanguage') || 'zh-Hans','Cache-Control':'no-store'};
  if (preset) {
    if (!conn) throw new Error('账号不可用');
    Object.keys(conn.headers).forEach(k => { if (k.toLowerCase() === 'authorization') headers['Authorization'] = conn.headers[k]; });
    headers['X-LobsterAI-Client-Capabilities'] = 'virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1';
  }
  const req = http.createHttp();
  try {
    const result = await req.request(origin+(preset ? '/api/models/available':'/api/models/pricing-catalog'),{
      header:headers,method:http.RequestMethod.GET,maxRedirects:0,usingCache:false,maxLimit:1048576,connectTimeout:20000,readTimeout:30000,
      expectDataType:http.HttpDataType.STRING});
    if (result.responseCode !== 200 || origin !== pricingOrigin() || preset && conn?.owner !== businessFormsConnection()?.owner) throw new Error('模型目录不可用');
    const envelope = JSON.parse(result.result as string) as Envelope;
    if (envelope.code !== 0 || !envelope.data) throw new Error('模型目录不可用');
    return JSON.stringify(envelope.data);
  } finally { req.destroy(); }
}
export async function loadCatalog():Promise<PriceCatalog> { return parseCatalog(await request(false)); }
export async function loadPresets():Promise<PricedModel[]> {
  const models = JSON.parse(await request(true)) as PricedModel[];
  return Array.isArray(models) ? models.filter(m => m && (m.modelId === 'yd-fast' || m.modelId === 'yd-ultra')) : [];
}
