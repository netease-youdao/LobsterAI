import { router } from '@kit.ArkUI';
import { serviceOrigin } from '../model/ServiceEnvironment';
import { accountService } from './provider';

export interface LoginReturn { expiredOwner?:string; expiredOrigin?:string; returnPage?:string }

export async function signInFromProfile(page:string):Promise<void> {
  const origin = serviceOrigin(AppStorage.get<boolean>('testEnvironment') === true);
  const owner = await accountService.currentAccountId?.();
  await router.pushUrl({url:'pages/LoginMethod',params:{returnPage:page,expiredOwner:owner,expiredOrigin:origin}});
}
