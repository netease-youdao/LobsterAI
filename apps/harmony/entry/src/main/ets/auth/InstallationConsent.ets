import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

export function installationAccepted(context:common.UIAbilityContext):boolean {
  try {
    const prefs = preferences.getPreferencesSync(context.getApplicationContext(),{name:'installation_privacy'});
    return prefs.getSync('accepted',false) === true;
  } catch (_) { return false; }
}

export async function acceptInstallationPrivacy(context:common.UIAbilityContext):Promise<void> {
  const ctx = context.getApplicationContext();
  const prefs = preferences.getPreferencesSync(ctx,{name:'installation_privacy'});
  prefs.putSync('accepted',true);
  try { await prefs.flush(); }
  catch (error) {
    prefs.deleteSync('accepted');
    throw error as Error;
  }
  ctx.eventHub.emit('lobsterInstallationConsent');
}
