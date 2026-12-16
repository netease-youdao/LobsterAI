import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { InputConnection } from './RemoteInputFile';

// The device catalog and cloud capabilities can finish in either order.
// Android uses the preference from before discovery, not the first device
// selected automatically while those requests are running.
export class HomeLocation {
  private scope:string = '';
  private store?:preferences.Preferences;
  private hadComputer:boolean = false;
  private picked?:boolean;
  deviceId:string = '';
  deviceName:string = '';

  bind(context:common.Context,conn?:InputConnection):void {
    const scope = conn ? JSON.stringify([conn.origin,conn.accountOwner || conn.owner]) : '';
    if (scope === this.scope) return;
    this.scope = scope;
    this.deviceId = '';
    this.deviceName = '';
    this.hadComputer = false;
    this.picked = undefined;
    this.store = undefined;
    if (!scope) return;
    try {
      const store = preferences.getPreferencesSync(context,{name:'cloud_location'});
      this.deviceId = store.getSync('desktop:'+scope,'') as string;
      this.deviceName = store.getSync('name:'+scope,'') as string;
      this.hadComputer = !!this.deviceId;
      this.store = store;
    } catch (_) { /* Preferences are optional while storage is unavailable. */ }
  }

  rememberDesktop(id:string,name:string):void {
    if (!id || (id === this.deviceId && name === this.deviceName)) return;
    this.deviceId = id;
    this.deviceName = name;
    try {
      this.store?.putSync('desktop:'+this.scope,id);
      this.store?.putSync('name:'+this.scope,name);
      this.store?.flush().catch(() => {});
    } catch (_) { /* Keep the in-memory selection. */ }
  }

  resolve(key:string,allowed:boolean):boolean {
    if (this.picked !== undefined) {
      this.pick(key,this.picked);
      return this.picked;
    }
    const initial = !this.hadComputer && allowed;
    try { return (this.store?.getSync(key,initial) as boolean | undefined) ?? initial; }
    catch (_) { return initial; }
  }

  pick(key:string,cloud:boolean):void {
    this.picked = cloud;
    if (!key || !this.store) return;
    try {
      this.store.putSync(key,cloud);
      this.store.flush().catch(() => {});
    } catch (_) { /* Keep the in-memory selection. */ }
  }
}
