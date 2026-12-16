import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import { InputConnection } from './RemoteInputFile';
const events = ['app_started','account_ready','auth_ready','profile_response','remote_response',
  'socket_failed','socket_closed','feedback_opened','feedback_response','feedback_failed',
  'image_import_ok','image_import_failed','artifact_opened','artifact_preview','artifact_failed'];
const limit = 512*1024;
const lifetime = 7*86400000;
const linePattern = /^\d{13} event=([a-z_]+)( status=\d{1,4})?( code=-?\d{1,8})?$/;

const badgePattern = /^\d{13} event=badge_notification_(request|permission|blocked|posted|cancel_requested|failed|snapshot) count=\d{1,8} reason=(foreground_unread|background_unread|permission_result) request=\d{1,12}( notifications_enabled=(true|false))?( channel_importance=\d)?( channel_badge=(true|false))?( active_notifications=[01])?$/;
export interface BadgeDiagnostic {
  event:string;
  count:number;
  reason:string;
  request:number;
  enabled?:boolean;
  level?:number;
  badge?:boolean;
  active?:number;
}

// Only typed protocol metadata enters the diagnostic attachment. Neither the
// scope marker nor any free-form server or exception text is exported.
class FeedbackDiagnostics {
  private directory = '';
  private scope = '';
  private epoch = 0;
  private ready = false;
  private pending = 0;
  private queue:Promise<void> = Promise.resolve();

  private key(conn?:InputConnection):string {
    return conn?.origin && conn.owner ? JSON.stringify([conn.origin,conn.accountOwner || conn.owner]) : '';
  }
  private file(index:number):string { return this.directory+'/events-'+index+'.log'; }
  private enqueue(work:()=>Promise<void>):Promise<void> {
    this.pending++;
    this.queue = this.queue.then(work).catch(() => {}).finally(() => { this.pending--; });
    return this.queue;
  }
  private async size(path:string):Promise<number> {
    if (!await fs.access(path)) return 0;
    const stat = await fs.lstat(path);
    if (!stat.isFile()) throw new Error('Invalid diagnostic file');
    if (stat.size > limit || Date.now()-stat.mtime*1000 > lifetime) {
      await fs.unlink(path);
      return 0;
    }
    return stat.size;
  }
  private async write(path:string,text:string,append:boolean):Promise<void> {
    const file = await fs.open(path,fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY |
      (append ? fs.OpenMode.APPEND : fs.OpenMode.TRUNC));
    try { await fs.write(file.fd,text); } finally { await fs.close(file); }
  }
  private async clean(remove:boolean):Promise<number> {
    let bytes = 0;
    for (let i=0;i<4;i++) {
      const path = this.file(i);
      const n = await this.size(path);
      bytes += n;
      if (remove && n) await fs.unlink(path);
    }
    return bytes;
  }
  configure(cacheDir:string,conn?:InputConnection):void {
    const key = this.key(conn);
    if (key === this.scope && this.directory === cacheDir+'/feedback-diagnostics') return;
    this.scope = key;
    this.ready = false;
    const epoch = ++this.epoch;
    this.enqueue(async () => {
      this.directory = cacheDir+'/feedback-diagnostics';
      if (!await fs.access(this.directory)) await fs.mkdir(this.directory,true);
      if (!(await fs.lstat(this.directory)).isDirectory()) return;
      const marker = this.directory+'/scope';
      const prior = await this.size(marker) ? await fs.readText(marker) : '';
      if (!key) {
        await this.clean(true);
        if (await fs.access(marker)) await fs.unlink(marker);
        return;
      }
      const salt = /^[a-f0-9-]{36}:[a-f0-9]{64}$/.test(prior) ? prior.slice(0,36) : util.generateRandomUUID();
      const md = cryptoFramework.createMd('SHA256');
      await md.update({data:new util.TextEncoder().encodeInto(salt+'|'+key)});
      const fingerprint = salt+':'+Array.from<number>((await md.digest()).data).map(n=>n.toString(16).padStart(2,'0')).join('');
      await this.clean(prior !== fingerprint);
      await this.write(marker,fingerprint,false);
      this.ready = epoch === this.epoch;
    });
    this.record(conn,'account_ready');
  }
  record(conn:InputConnection|undefined,event:string,status?:number,code?:number):void {
    if (!this.scope || this.key(conn) !== this.scope || this.pending >= 256 || !events.includes(event)) return;
    const line = Date.now()+' event='+event+(status !== undefined ? ' status='+status : '')+(code !== undefined ? ' code='+code : '');
    if (linePattern.test(line)) this.append(line);
  }
  recordBadge(conn:InputConnection|undefined,entry:BadgeDiagnostic):void {
    if (!this.scope || this.key(conn) !== this.scope || this.pending >= 256) return;
    const line = Date.now()+' event=badge_notification_'+entry.event+' count='+entry.count+
      ' reason='+entry.reason+' request='+entry.request+
      (entry.enabled === undefined ? '' : ' notifications_enabled='+entry.enabled)+
      (entry.level === undefined ? '' : ' channel_importance='+entry.level)+
      (entry.badge === undefined ? '' : ' channel_badge='+entry.badge)+
      (entry.active === undefined ? '' : ' active_notifications='+entry.active);
    if (badgePattern.test(line)) this.append(line);
  }
  private append(line:string):void {
    const epoch = this.epoch;
    this.enqueue(async () => {
      if (epoch !== this.epoch || !this.ready) return;
      if (await this.size(this.file(0))+line.length+1 > limit) {
        if (await this.size(this.file(3))) await fs.unlink(this.file(3));
        for (let i=2;i>=0;i--) {
          if (await this.size(this.file(i))) await fs.rename(this.file(i),this.file(i+1));
        }
      }
      await this.write(this.file(0),line+'\n',true);
    });
  }
  async snapshot(conn:InputConnection):Promise<string[]> {
    const epoch = this.epoch;
    const lines:string[] = [];
    if (!this.scope || this.key(conn) !== this.scope) return lines;
    await this.enqueue(async () => {
      if (!this.ready || epoch !== this.epoch) return;
      for (let i=3;i>=0;i--) {
        const path = this.file(i);
        if (!await this.size(path)) continue;
        for (const line of (await fs.readText(path)).split('\n')) {
          const match = linePattern.exec(line);
          if (((match && events.includes(match[1])) || badgePattern.test(line)) && Date.now()-Number(line.slice(0,13)) <= lifetime) lines.push(line);
        }
      }
    });
    return epoch === this.epoch ? lines : [];
  }
  async maintain(remove:boolean):Promise<number> {
    const epoch = this.epoch;
    let bytes = 0;
    await this.enqueue(async () => {
      if (this.ready && epoch === this.epoch) bytes = await this.clean(remove);
    });
    return bytes;
  }
}
export const feedbackDiagnostics = new FeedbackDiagnostics();
