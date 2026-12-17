export class CloudDownloadServerError extends Error {
  constructor(status:number) { super('File download failed (HTTP ' + status + ')'); }
}

interface NetworkError extends Error { code?:number }

function transient(error:Error):boolean {
  if (error instanceof CloudDownloadServerError) return true;
  const code = (error as NetworkError).code;
  return code !== undefined && [2300005,2300006,2300007,2300018,2300028,2300052,2300055,2300056].includes(code);
}

export async function readCloudChunk<T>(read:()=>Promise<T>,current:()=>boolean,
  delay:(ms:number)=>Promise<void> = (ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))):Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (!current()) throw new Error('任务已切换');
    try {
      const result = await read();
      if (!current()) throw new Error('任务已切换');
      return result;
    } catch (error) {
      if (attempt >= 2 || !current() || !transient(error as Error)) throw error as Error;
      await delay(300 * (attempt + 1));
    }
  }
}
