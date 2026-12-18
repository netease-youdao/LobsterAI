import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

export function restoreEnvironment(ctx:common.Context):void {
  const prefs = preferences.getPreferencesSync(ctx,{name:'service_environment'});
  AppStorage.setOrCreate('testEnvironment',prefs.getSync('test',false) === true);
}

export async function switchEnvironment(ctx:common.UIAbilityContext,test:boolean):Promise<void> {
  const prefs = preferences.getPreferencesSync(ctx,{name:'service_environment'});
  const previous = prefs.getSync('test',false) === true;
  if (test === previous) return;
  try {
    prefs.putSync('test',test);
    await prefs.flush();
    // Start a new process so outstanding requests and credentials stay in the old environment.
    await ctx.restartApp({bundleName:ctx.abilityInfo.bundleName,abilityName:ctx.abilityInfo.name,
      parameters:{showAboutAfterSwitch:true}});
  } catch (error) {
    prefs.putSync('test',previous);
    await prefs.flush();
    throw error as Error;
  }
}
