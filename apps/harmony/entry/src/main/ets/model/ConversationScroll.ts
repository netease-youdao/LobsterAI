export function showReturnButton(scrolled:boolean,following:boolean,remaining:number,visible:boolean):boolean {
  return scrolled && !following && remaining>(visible ? 40 : 80);
}

// Sample a streaming response at most once per Android follow interval. Restarting
// a debounce on every token would postpone scrolling until the answer was done.
export class ConversationTail {
  private timer:number = -1;
  private positioned:boolean = false;

  // At 1600 vp/s, cap animated catch-up at 200 ms even if a Web view
  // resolves a long historical reply after the first layout.
  canAnimate(distance:number):boolean {
    return distance <= 320;
  }

  schedule(move:(animate:boolean) => boolean):void {
    if (this.timer !== -1) return;
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (move(this.positioned)) this.positioned = true;
    },this.positioned ? 60 : 0);
  }

  reset():void {
    clearTimeout(this.timer);
    this.timer = -1;
    this.positioned = false;
  }
}
