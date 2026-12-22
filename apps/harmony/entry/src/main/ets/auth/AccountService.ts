import { common } from '@kit.AbilityKit';
import { UIContext } from '@kit.ArkUI';

export class AccountSessionError extends Error {}

export interface UpstreamSms { number: string; body: string; }
export interface WorkspaceTeam { id:string; name:string; administrator:boolean }
export interface WorkspaceLogin {
  discover():Promise<WorkspaceTeam[]>;
  select(id?:string):Promise<void>;
  cancel():void;
}

export interface SmsLogin {
  sendCode(phone: string, ui: UIContext): Promise<UpstreamSms | undefined>;
  verifyCode(phone: string, code?: string): Promise<void>;
}

export interface BrowserSignIn {
  logo:Resource;
  restore(ctx:common.UIAbilityContext):void;
  start(ctx:common.UIAbilityContext):Promise<void>;
  receive(ctx:common.UIAbilityContext,uri:string):Promise<void>;
  cancel(ctx:common.UIAbilityContext):void;
  confirm():Promise<void>;
}
export interface AccountDisplay { name:string; avatarUrl?:string; }

export interface AccountService {
  testServiceOrigin?:string;
  browser?:BrowserSignIn;
  workspaces?:WorkspaceLogin;
  portalBase?(origin:string):string;
  currentAccountId?():Promise<string>;
  currentAccount?():Promise<string>;
  currentDisplay?():Promise<AccountDisplay|undefined>;
  accountDisplay?(owner:string,origin:string,nickname?:string):Promise<AccountDisplay|undefined>;
  sms?: SmsLogin;
  closePhoneAccount?(owner:string,checkOnly:boolean):Promise<string>;
  onSessionExpiry?(listener?:((owner:string,origin:string) => void)):void;
  signOut?(): Promise<void>;
  refreshBusinessAuthorization?(owner:string,origin:string,rejected:string):Promise<string>;
  syncConnections?(retry?:boolean): Promise<void>;
  unavailableMessage: string;
}
