import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { InputConnection } from './RemoteInputFile';
import { settingsRequest } from './AgentSettingsRequest';
import { registeredScheduleClient, scheduleBase, scheduleSupport, ScheduleSupport,
  ScheduleBinding, ScheduleJournal, PendingOperation, ScheduleFailure } from './DesktopSchedules';

export interface ScheduleDestination { owner:string; origin:string; device:string; session:string }

// No preview, account-only credentials or fallback platform registration here.
export function scheduleConnection():InputConnection | undefined {
  const remote = AppStorage.get<InputConnection>('remoteInputConnection');
  const business = AppStorage.get<InputConnection>('businessConnection');
  if (!remote || !business || remote.accountOwner !== business.owner || remote.origin !== business.origin ||
    !registeredScheduleClient(remote.origin,remote.owner,remote.accountOwner,remote.headers)) return undefined;
  return remote;
}

export async function discoverSchedules(conn:InputConnection,current:()=>boolean):Promise<ScheduleSupport> {
  const raw = await settingsRequest(conn,current)(scheduleBase+'capabilities');
  return scheduleSupport(raw,conn.headers);
}

// Keep identifiers only. The existing remote owner already covers client device and data generation.
export class ScheduleReceipts implements ScheduleJournal {
  private key:string;
  private store:preferences.Preferences;

  constructor(ctx:common.Context,conn:InputConnection,device:string,binding:ScheduleBinding) {
    const scope = JSON.stringify([conn.origin,conn.accountOwner,conn.owner,device,binding.bindingId,
      binding.bindingVersion,binding.accountEpoch]);
    const hash = cryptoFramework.createMd('SHA256');
    hash.updateSync({data:new util.TextEncoder().encodeInto(scope)});
    this.key = Array.from<number>(hash.digestSync().data).map((n:number) => n.toString(16).padStart(2,'0')).join('');
    this.store = preferences.getPreferencesSync(ctx,{name:'desktop_schedule_receipts'});
  }

  pending():PendingOperation[] {
    return JSON.parse(this.store.getSync(this.key,'[]') as string) as PendingOperation[];
  }

  private async write(values:PendingOperation[]):Promise<void> {
    if (values.length) this.store.putSync(this.key,JSON.stringify(values)); else this.store.deleteSync(this.key);
    await this.store.flush();
  }

  async save(value:PendingOperation):Promise<void> {
    if (['list','get','runs','preview'].includes(value.type)) return;
    const values = this.pending();
    if (values.some(p => p.scheduleId === value.scheduleId)) throw new ScheduleFailure(47307);
    await this.write(values.concat([value]));
  }

  async clear(id:string):Promise<void> {
    const values = this.pending();
    if (values.some(p => p.id === id)) await this.write(values.filter(p => p.id !== id));
  }
}
