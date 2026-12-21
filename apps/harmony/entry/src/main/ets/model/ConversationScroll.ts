export function showReturnButton(scrolled:boolean,following:boolean,remaining:number,visible:boolean):boolean {
  return scrolled && !following && remaining>(visible ? 40 : 80);
}

// Match Android and iOS: reveal once, after the first Markdown renders and
// bottom alignment have settled. A stalled Web view must never block reading.
export class ConversationReveal {
  private started:boolean = false;
  private pending = new Set<() => void>();
  private settleTimer:number = -1;
  private deadline:number = -1;
  private anchored?:() => boolean;
  private onReveal?:() => void;

  get waiting():boolean { return !!this.onReveal; }

  start(history:boolean,anchored:() => boolean,onReveal:() => void):void {
    if (this.started) return;
    this.started = true;
    if (!history) return;
    this.anchored = anchored;
    this.onReveal = onReveal;
    this.deadline = setTimeout(() => this.finish(),900);
    this.layoutChanged();
  }

  trackMarkdown():(() => void) | undefined {
    if (!this.waiting) return undefined;
    const complete = ():void => {
      if (this.pending.delete(complete)) this.layoutChanged();
    };
    this.pending.add(complete);
    this.layoutChanged();
    return complete;
  }

  layoutChanged():void {
    if (!this.waiting) return;
    clearTimeout(this.settleTimer);
    if (this.pending.size) return;
    this.settleTimer = setTimeout(() => {
      if (this.anchored?.()) this.finish();
    },70);
  }

  private finish():void {
    const reveal = this.onReveal;
    this.cancel();
    reveal?.();
  }

  cancel():void {
    clearTimeout(this.settleTimer);
    clearTimeout(this.deadline);
    this.pending.clear();
    this.anchored = undefined;
    this.onReveal = undefined;
  }
}

// Sample a streaming response at most once per Android follow interval. Restarting
// a debounce on every token would postpone scrolling until the answer was done.
export class ConversationTail {
  readonly reveal = new ConversationReveal();
  private timer:number = -1;
  private positioned:boolean = false;

  // At 1600 vp/s, cap animated catch-up at 200 ms even if a Web view
  // resolves a long historical reply after the first layout.
  canAnimate(distance:number):boolean {
    return distance <= 320;
  }

  schedule(move:(animate:boolean) => boolean,immediate:boolean = false):void {
    this.reveal.layoutChanged();
    if (this.timer !== -1 && !immediate) return;
    if (immediate) clearTimeout(this.timer);
    const animate = this.positioned && !this.reveal.waiting && !immediate;
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (move(animate)) this.positioned = true;
    },animate ? 60 : 0);
  }

  reset():void {
    clearTimeout(this.timer);
    this.timer = -1;
    this.positioned = false;
  }
}
