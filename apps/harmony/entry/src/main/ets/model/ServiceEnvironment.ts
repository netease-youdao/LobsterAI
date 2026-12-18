const defaultTestOrigin = 'https://example.invalid';
let testOrigin = defaultTestOrigin;

// The optional application extension sets its HTTPS origin before startup.
export function useTestServiceOrigin(origin:string = defaultTestOrigin):void {
  if (!/^https:\/\/[a-zA-Z0-9.-]+$/.test(origin)) throw new Error('Invalid test service origin');
  testOrigin = origin;
}

export function serviceOrigin(test:boolean):string {
  return test ? testOrigin : 'https://lobsterai-server.youdao.com';
}

export class TestModeGesture {
  private first:number = -1;
  private count:number = 0;

  tap(now:number):boolean {
    if (this.first < 0 || now < this.first || now-this.first >= 3000) {
      this.first = now;
      this.count = 0;
    }
    if (++this.count < 10) return false;
    this.reset();
    return true;
  }

  reset():void {
    this.first = -1;
    this.count = 0;
  }
}
