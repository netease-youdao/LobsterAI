interface RateLimitDetails {
  retryable?:boolean;
  limitKind?:string;
  retryAfterMs?:number;
  reasonDetail?:string;
}

interface LimitEnvelope {
  code?:number;
  message?:string;
  data?:RateLimitDetails;
}

const maxDelay = 2147483647;

function retryAfterMs(headers:Record<string,string>, now:number):number {
  const key = Object.keys(headers).find(name => name.toLowerCase() === 'retry-after');
  if (!key) return 0;
  const value = String(headers[key]).trim();
  if (/^\d+$/.test(value)) return Math.min(maxDelay,Number(value)*1000);
  if (!/^[A-Za-z]{3}, /.test(value)) return 0;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0,Math.min(maxDelay,date-now)) : 0;
}

export class SnapshotRateLimit extends Error {
  readonly delay:number;
  readonly canRetry:boolean;
  readonly admissionBusy:boolean;

  constructor(body:string, headers:Record<string,string> = {}, now:number = Date.now()) {
    let envelope:LimitEnvelope = {};
    try { envelope = JSON.parse(body) as LimitEnvelope; } catch { /* A proxy can send an empty HTTP 429. */ }
    const data = envelope?.data;
    const message = data?.reasonDetail || envelope?.message;
    super(typeof message === 'string' && message.trim() ? message : '请求过于频繁，请稍后重试。');
    const ms = data?.retryAfterMs;
    this.delay = Math.max(retryAfterMs(headers,now),ms && Number.isFinite(ms) ? Math.min(ms,maxDelay) : 0);
    const code = envelope?.code ?? -1;
    this.admissionBusy = code === 47011 && data?.limitKind === 'database_admission' && data.retryable === true;
    this.canRetry = (code === 47011 || code === -1) && data?.retryable !== false &&
      !['mobile_connections','device_reconnect_cooldown','device_connection_closing'].includes(data?.limitKind || '');
  }
}

// The active detail owns this budget. Socket hints and polling share a single monotonic deadline.
export class SnapshotReadRetry {
  private attempts:number = 0;
  private deadline:number = 0;
  manual:boolean = false;

  reset():void {
    this.attempts = 0;
    this.deadline = 0;
    this.manual = false;
  }

  remaining(now:number):number {
    return Math.max(0,this.deadline-now);
  }

  throttle(error:SnapshotRateLimit, live:boolean, now:number):boolean {
    if (!error.canRetry || this.attempts >= 3) {
      this.manual = true;
      return false;
    }
    if (!live) {
      // An initial/cache-only read exposes retry immediately, but background hints must respect Retry-After.
      this.deadline = now + Math.max(6000,error.delay);
      return false;
    }
    this.deadline = now + Math.max(2000 * 2 ** this.attempts,error.delay);
    this.attempts++;
    return true;
  }
}

// Match Android's RemoteCatalogRequestGate. One queue per registered binding,
// including pagination. Snapshots, commands and other GETs never use this queue.
export class RemoteCatalogRequestGate {
  private tail:Promise<void> = Promise.resolve();
  private nextAt = 0;
  private now:()=>number;
  private sleep:(ms:number)=>Promise<void>;

  constructor(now:()=>number,sleep:(ms:number)=>Promise<void>) {
    this.now = now;
    this.sleep = sleep;
  }

  execute(current:()=>boolean,read:()=>Promise<string>):Promise<string> {
    const result = this.tail.then(() => this.run(current,read));
    this.tail = result.then(() => {},() => {});
    return result;
  }

  private async run(current:()=>boolean,read:()=>Promise<string>):Promise<string> {
    let retries = 0;
    while (current()) {
      const remaining = this.nextAt - this.now();
      if (remaining > 0) {
        await this.sleep(Math.min(250,remaining));
        continue;
      }
      try {
        const value = await read();
        if (!current()) break;
        this.nextAt = this.now()+200;
        return value;
      } catch (error) {
        if (!(error instanceof SnapshotRateLimit)) throw error as Error;
        this.nextAt = this.now()+Math.max(error.delay,2000 * 2 ** retries);
        if (retries >= 3) throw error;
        retries++;
      }
    }
    throw new Error('CONNECTION_NOT_READY');
  }
}
