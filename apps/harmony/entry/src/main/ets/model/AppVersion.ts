interface StoreVersions { huawei?:string }
interface VersionData { value?:StoreVersions }
interface VersionCatalog { code?:number; data?:VersionData }

function versionParts(version:string):number[] | undefined {
  if (!/^[0-9]+(\.[0-9]+){0,2}$/.test(version)) return undefined;
  const parts = version.split('.').map((part:string) => Number(part));
  if (parts.some(value => value > 2147483647)) return undefined;
  while (parts.length < 3) parts.push(0);
  return parts;
}

export function mobileVersionUrl(test:boolean):string {
  return 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/' + (test ? 'test' : 'prod') + '/mobile-version';
}

export function availableAppVersion(body:string, installed:string):string {
  let catalog:VersionCatalog;
  try { catalog = JSON.parse(body) as VersionCatalog; } catch { return ''; }
  if (catalog?.code !== 0) return '';
  // Both the profile and the prompt open the Huawei store.
  const version = catalog.data?.value?.huawei;
  if (typeof version !== 'string') return '';
  const current = versionParts(installed);
  const latest = versionParts(version.trim());
  if (!current || !latest) return '';
  for (let i = 0; i < latest.length; i++) {
    if (latest[i] !== current[i]) return latest[i] > current[i] ? version.trim() : '';
  }
  return '';
}
