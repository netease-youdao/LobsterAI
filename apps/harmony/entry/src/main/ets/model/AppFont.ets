import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { settings } from '@kit.BasicServicesKit';

export const fontScales: number[] = [0.94,1,1.12,1.24,1.35];
export interface FontPreference { follow: boolean; step: number }

export function readFont(ctx: common.UIAbilityContext): FontPreference {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  const step = store?.getSync('fontStep',1);
  return {follow:store?.getSync('systemFont',true) !== false,
    step:typeof step === 'number' && Number.isInteger(step) ? Math.max(0,Math.min(fontScales.length-1,step)) : 1};
}

export function applyFont(ctx: common.UIAbilityContext, pref: FontPreference, force:boolean = false): void {
  const scale = pref.follow ? Number(settings.getValueSync(ctx,settings.display.FONT_SCALE,'1',settings.domainName.USER_PROPERTY)) : fontScales[pref.step];
  const target = scale > 0 && Number.isFinite(scale) ? scale : 1;
  if (force || Math.abs((ctx.config?.fontSizeScale ?? 1)-target) > 0.001) ctx.getApplicationContext().setFontSizeScale(target);
  AppStorage.setOrCreate('appFontScale',target);
}

export async function saveFont(ctx: common.UIAbilityContext, pref: FontPreference): Promise<void> {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  store.putSync('systemFont',pref.follow);
  store.putSync('fontStep',pref.step);
  applyFont(ctx,pref,true);
  await store.flush();
}
