interface IconVariant { displayName?:string; iconKey?:string }
interface IconEntry extends IconVariant { requiresProviderKey?:boolean; providers?:Record<string,IconVariant> }
export type IconCatalog = Record<string,IconEntry>;

const providerKeys:Record<string,string> = {
  openai:'OpenAI', anthropic:'Anthropic', deepseek:'DeepSeek', qwen:'Qwen', zhipu:'Zhipu', qianfan:'Qianfan',
  volcengine:'Volcengine', moonshot:'Moonshot', minimax:'MiniMax', gemini:'Gemini', ollama:'Ollama',
  openrouter:'OpenRouter', 'github-copilot':'GitHubCopilot', youdaozhiyun:'YouDaoZhiYun', happyhorse:'HappyHorse',
  xai:'Xai', stepfun:'Stepfun', xiaomi:'Xiaomi', doubao:'Doubao', 'lm-studio':'LmStudio', custom:'Custom'
};
const hints:Record<string,string[]> = {
  Doubao:['doubao','豆包'], DeepSeek:['deepseek'], MiniMax:['minimax'], Moonshot:['kimi','moonshot'],
  Zhipu:['glm','zhipu'], Qwen:['qwen','qwq','qvq'], Anthropic:['claude','anthropic'], Gemini:['gemini'],
  OpenAI:['gpt','openai'], YouDaoZhiYun:['hy3','youdao']
};
function normalized(value?:string):string { return typeof value === 'string' ? value.trim().toLowerCase() : ''; }
function owns<T>(values:Record<string,T>,key:string):boolean { return Object.prototype.hasOwnProperty.call(values,key); }

export function parseIconCatalog(raw:string):IconCatalog {
  const entries = (JSON.parse(raw) as CatalogEnvelope)?.data?.value;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('模型图标目录无效');
  return entries;
}
interface CatalogEnvelope { data?:{ value?:IconCatalog } }

export function modelIconKey(entries:IconCatalog,name:string,modelId:string = '',provider:string = ''):string {
  const label = normalized(name), source = normalized(provider);
  const knownProvider = owns(providerKeys,source) ? providerKeys[source] : '';
  const fallback = ():string => {
    if (label === '快速' || label === 'fast') return 'BalancedModel';
    if (label === '旗舰' || label === 'flagship') return 'UltimateModel';
    return knownProvider || Object.keys(hints).find(key => hints[key].some(word => label.includes(word))) || 'Custom';
  };
  const exact = owns(entries,modelId) ? entries[modelId] : undefined;
  if (exact && typeof exact === 'object') {
    if (!exact.requiresProviderKey && exact.iconKey) return exact.iconKey;
    const variants = exact.providers || {};
    const match = Object.keys(variants).find(key => normalized(key) === source);
    return (match && variants[match]?.iconKey) || fallback();
  }
  if (!label) return fallback();
  const keys = new Set<string>(), presets = new Set<string>();
  for (const id of Object.keys(entries)) {
    const entry = entries[id];
    if (!entry || typeof entry !== 'object') continue;
    const variants = Object.values(entry.providers || {});
    if (normalized(id) !== label && normalized(entry.displayName) !== label &&
      !variants.some(v => normalized(v?.displayName) === label)) continue;
    if (entry.iconKey === 'BalancedModel' || entry.iconKey === 'UltimateModel') presets.add(entry.iconKey);
    if (!entry.requiresProviderKey && entry.iconKey) keys.add(entry.iconKey);
    else variants.forEach(v => { if (v?.iconKey) keys.add(v.iconKey); });
  }
  if (presets.size === 1) return Array.from(presets)[0];
  return knownProvider || (keys.size === 1 ? Array.from(keys)[0] : fallback());
}
