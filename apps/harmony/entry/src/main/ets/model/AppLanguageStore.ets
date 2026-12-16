import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { i18n } from '@kit.LocalizationKit';
import { languagePreference,resolveLanguage } from './AppLanguage';

const key = 'app.language.preference.v1';
function apply(value:string):void {
  const language = resolveLanguage(value,i18n.System.getSystemLanguage());
  AppStorage.setOrCreate('languagePreference',value);
  AppStorage.setOrCreate('appLanguage',language);
}
export function restoreLanguage(ctx:common.Context):void {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  apply(languagePreference(store.getSync(key,'system')));
}
export async function selectLanguage(ctx:common.Context,value:string):Promise<void> {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  const next = languagePreference(value);
  store.putSync(key,next);
  apply(next);
  await store.flush();
}
