export const languageOptions:string[] = ['system','zh-Hans','en'];
export function languagePreference(value:unknown):string {
  return typeof value === 'string' && languageOptions.includes(value) ? value : 'system';
}
export function resolveLanguage(preference:string,systemTag:string):string {
  if (preference === 'en' || preference === 'zh-Hans') return preference;
  return /^(zh-hans|zh-cn|zh-sg)/i.test(systemTag) ? 'zh-Hans' : 'en';
}
export function languageOptionTitle(preference:string,language:string):string {
  if (preference === 'en') return 'English';
  if (preference === 'zh-Hans') return language === 'en' ? 'Simplified Chinese' : '简体中文';
  return language === 'en' ? 'System Default' : '跟随系统';
}
