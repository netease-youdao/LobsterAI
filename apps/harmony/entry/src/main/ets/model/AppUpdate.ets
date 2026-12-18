import { bundleManager, common } from '@kit.AbilityKit';
import { productViewManager } from '@kit.AppGalleryKit';
import { http } from '@kit.NetworkKit';
import { availableAppVersion, mobileVersionUrl } from './AppVersion';

export async function checkAppUpdate():Promise<void> {
  const test = AppStorage.get<boolean>('testEnvironment') === true;
  AppStorage.setOrCreate('availableAppVersion','');
  const request = http.createHttp();
  let expired = false;
  const timeout = setTimeout(() => { expired = true; request.destroy(); },8000);
  try {
    const installed = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
    const response = await request.request(mobileVersionUrl(test),{
      usingCache:false, maxRedirects:0, maxLimit:65536, connectTimeout:8000, readTimeout:8000,
      expectDataType:http.HttpDataType.STRING
    });
    if (expired || response.responseCode !== 200 || test !== (AppStorage.get<boolean>('testEnvironment') === true)) return;
    const latest = availableAppVersion(response.result as string,installed);
    if (latest) AppStorage.setOrCreate('availableAppVersion',latest);
  } catch (_) {
    // Optional catalog failures should not interrupt startup.
  } finally {
    clearTimeout(timeout);
    if (!expired) request.destroy();
  }
}

export function openUpdatePage(ctx:common.UIAbilityContext, unavailable:() => void):void {
  const bundleName = ctx.abilityInfo.bundleName;
  const openMarket = ():void => {
    ctx.startAbility({action:'ohos.want.action.viewData',uri:'appmarket://details?id='+bundleName}).catch(unavailable);
  };
  try { productViewManager.loadProduct(ctx,{parameters:{bundleName}},{onError:openMarket}); }
  catch (_) { openMarket(); }
}
