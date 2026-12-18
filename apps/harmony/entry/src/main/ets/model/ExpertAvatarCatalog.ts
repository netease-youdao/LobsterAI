interface ExpertManifest {
  schemaVersion:number;
  version:string;
  sha256:string;
  catalogUrl:string;
}
interface ManifestEnvelope { data?:ManifestValue }
interface ManifestValue { value?:string|ExpertManifest }
interface Expert { icon?:string }
interface Experts { schemaVersion:number; version:string; experts:Expert[] }
export interface AvatarMapping { version:string; sha256:string; images:Record<string,string> }
export function expertImageRef(key:string):boolean { return /^expert_url_v1_[0-9a-f]{64}$/.test(key); }
const assetHost = /^https:\/\/(?:shared\.ydstatic\.com|ydhardwarecommon\.nosdn\.127\.net)(?=\/|\?|$)/i;
function publicAsset(url:string):boolean {
  return typeof url==='string' && url.length <= 2048 && !/[\s\u0000-\u001f\u007f-\u009f\\#]/.test(url) &&
    assetHost.test(url) && !/%(?![0-9A-Fa-f]{2})/.test(url);
}
export function expertImageUrl(url:string):boolean {
  if (!publicAsset(url) || url.includes('?')) return false;
  try {
    const path = url.replace(assetHost,'');
    if (!path.startsWith('/')) return false;
    const segments = path.slice(1).split('/').map(segment => decodeURIComponent(segment));
    return segments.every(s => !!s && s!=='.' && s!=='..' && !/[%/\\?#\u0000-\u001f\u007f-\u009f\uFFFD]/.test(s)) &&
      /\.(?:webp|png|jpe?g)$/i.test(segments[segments.length-1]);
  } catch { return false; }
}
function validVersion(value:string):boolean { return typeof value==='string' && value.length>0 && value.length<=100; }
export function expertManifest(raw:string):ExpertManifest {
  const value = (JSON.parse(raw) as ManifestEnvelope)?.data?.value;
  const manifest = typeof value==='string' ? JSON.parse(value) as ExpertManifest : value;
  if (manifest?.schemaVersion!==1 || !validVersion(manifest.version) || !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    !publicAsset(manifest.catalogUrl)) throw new Error('专家头像清单无效');
  return manifest;
}
export function expertMapping(raw:string,manifest:ExpertManifest,digest:string,keyOf:(url:string)=>string):AvatarMapping {
  if (digest!==manifest.sha256) throw new Error('专家目录校验失败');
  const catalog = JSON.parse(raw) as Experts;
  if (catalog.schemaVersion!==1 || catalog.version!==manifest.version || !Array.isArray(catalog.experts) ||
    catalog.experts.length>1000) throw new Error('专家目录版本无效');
  const images:Record<string,string> = {};
  for (const expert of catalog.experts) {
    const url = typeof expert?.icon==='string' ? expert.icon.trim() : '';
    if (expertImageUrl(url)) images[keyOf(url)] = url;
  }
  return {version:manifest.version,sha256:digest,images};
}
export function restoreMapping(raw:string,keyOf:(url:string)=>string):AvatarMapping {
  const mapping = JSON.parse(raw) as AvatarMapping;
  if (!validVersion(mapping.version) || !/^[0-9a-f]{64}$/.test(mapping.sha256) || !mapping.images ||
    typeof mapping.images!=='object' || Array.isArray(mapping.images)) throw new Error('专家头像缓存无效');
  const keys = Object.keys(mapping.images);
  if (keys.length>1000 || !keys.every(key => expertImageRef(key) && expertImageUrl(mapping.images[key]) &&
    keyOf(mapping.images[key])===key)) throw new Error('专家头像索引无效');
  return mapping;
}
