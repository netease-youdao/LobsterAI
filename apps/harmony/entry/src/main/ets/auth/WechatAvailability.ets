import { common } from '@kit.AbilityKit';
import { InputConnection } from '../model/RemoteInputFile';
import { CheckoutAvailability } from '../model/PurchasePlans';

type AvailabilityProvider = (ctx:common.UIAbilityContext,english:boolean,current:() => boolean) => Promise<CheckoutAvailability>;

export let wechatAvailability: AvailabilityProvider = async () => {
  const unavailable: CheckoutAvailability = {choices:[],pending:false,error:''};
  return unavailable;
};

export interface Renewal {
  id:string; name:string; status:string; canClose:boolean; nextDate:string; price:string; estimated:boolean;
  end:string; inFlight:boolean; reference:string; pollMs:number
}
export interface RenewalSummary { items:Renewal[]; apple:string }
export interface RenewalService {
  read:(conn:InputConnection,english:boolean,current:() => boolean) => Promise<RenewalSummary>;
  cancel:(ctx:common.UIAbilityContext,conn:InputConnection,current:() => boolean,id:string) => Promise<void>;
}
export let renewalService:RenewalService | undefined = undefined;

export function useWechatAvailability(provider:AvailabilityProvider,renewals:RenewalService):void {
  wechatAvailability = provider;
  renewalService = renewals;
}
