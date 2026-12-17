import type { Desktop } from './DesktopCatalog';

// Hold a newly stale label until another snapshot confirms it. Permissions and actions use the raw device.
export class DesktopSyncDisplay {
  private mode: 'sync' | 'connection';

  constructor(mode: 'sync' | 'connection' = 'sync') { this.mode = mode; }

  private raw(device:Desktop):string {
    return this.mode === 'sync' ? device.syncStatus ?? '' : device.connectionStatus;
  }
  private fallback():string { return this.mode === 'sync' ? 'stale' : 'unknown'; }

  private statuses = new Map<string,string>();
  private pending = new Map<string,number>();

  get needsConfirmation():boolean { return this.pending.size > 0; }

  status(device:Desktop):string { return this.statuses.get(device.deviceId) ?? this.raw(device); }

  update(devices:Desktop[],now:number):void {
    const next = new Map<string,string>();
    const pending = new Map<string,number>();
    for (const d of devices) {
      const raw = this.raw(d);
      const previous = this.statuses.get(d.deviceId);
      const since = this.pending.get(d.deviceId) ?? now;
      const transient = this.mode === 'sync' ? raw === 'stale' && d.connectionStatus === 'online' &&
        previous !== undefined && previous !== 'stale' && previous !== 'error' : raw === 'offline' && previous === 'online';
      const hold = transient && d.remoteEnabled && !d.connectionBlockReason &&
        d.grant?.status === 'active' && d.grant.permissions.includes('sessions:read') && now - since < 4000;
      next.set(d.deviceId,hold ? previous! : raw);
      if (hold) pending.set(d.deviceId,since);
    }
    this.statuses = next;
    this.pending = pending;
  }

  expire(now:number):void {
    for (const [id,since] of this.pending) {
      if (now - since >= 12000) {
        this.statuses.set(id,this.fallback());
        this.pending.delete(id);
      }
    }
  }

  confirmationFailed():void {
    for (const id of this.pending.keys()) this.statuses.set(id,this.fallback());
    this.pending.clear();
  }
}
