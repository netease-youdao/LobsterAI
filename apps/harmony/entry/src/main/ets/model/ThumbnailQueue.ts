interface RequestFailure extends Error {
  httpStatus?:number;
  code?:number;
}

export class ArtifactHttpError extends Error {
  httpStatus:number;
  constructor(status:number,message:string) {
    super(message);
    this.httpStatus = status;
  }
}

export function thumbnailUnavailable(error:RequestFailure):boolean {
  return [403,404,410].includes(error.httpStatus ?? 0);
}

const delays = [1000,3000,5000];
export function thumbnailDelay(error:RequestFailure,attempt:number):number {
  const status = error.httpStatus ?? 0;
  const transient = status === 408 || status === 429 || (status >= 500 && status < 600) ||
    error.message === 'TIMEOUT' || [2300006,2300007,2300028,2300056].includes(error.code ?? 0);
  return transient ? delays[attempt] ?? 0 : 0;
}

class ThumbnailQueue {
  private active:number = 0;
  private waiting:Array<() => void> = [];

  private async run(current:() => boolean,load:() => Promise<string>):Promise<string> {
    if (this.active < 2) this.active++;
    else await new Promise<void>(resolve => { this.waiting.push(resolve); });
    try {
      return current() ? await load() : '';
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  async load(current:() => boolean,load:() => Promise<string>):Promise<string> {
    let attempt = 0;
    while (current()) {
      try {
        return await this.run(current,load);
      } catch (error) {
        const delay = thumbnailDelay(error as Error,attempt++);
        if (!delay || !current()) throw error as Error;
        await new Promise<void>(resolve => { setTimeout(resolve,delay); });
      }
    }
    return '';
  }
}

export const thumbnailQueue = new ThumbnailQueue();
