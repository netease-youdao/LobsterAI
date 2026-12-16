import { common } from '@kit.AbilityKit';
import { CheckoutAvailability } from '../model/PurchasePlans';

type AvailabilityProvider = (ctx:common.UIAbilityContext,english:boolean,current:() => boolean) => Promise<CheckoutAvailability>;

export let wechatAvailability: AvailabilityProvider = async () => {
  const unavailable: CheckoutAvailability = {choices:[],pending:false,error:''};
  return unavailable;
};

export function useWechatAvailability(provider: AvailabilityProvider): void { wechatAvailability = provider; }
