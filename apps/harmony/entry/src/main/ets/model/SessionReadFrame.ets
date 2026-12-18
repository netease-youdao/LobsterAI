import { FrameCallback } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { hasActiveOverlay } from './AppTheme';

class DisplayedFrame extends FrameCallback {
  private rendered:()=>void;
  constructor(rendered:()=>void) { super(); this.rendered = rendered; }
  onIdle():void { this.rendered(); }
}

// Revoke a scheduled acknowledgement when the timeline changes or leaves the
// window. Sheet dismissal and regaining focus need not change the snapshot.
export class SessionReadFrame {
  private revision:number = 0;
  private retry:number = -1;
  cancel():void {
    this.revision++;
    clearTimeout(this.retry);
    this.retry = -1;
  }
  schedule(ui:UIContext,acknowledge:()=>void):void {
    this.cancel();
    const version = this.revision;
    const frame = ():void => {
      if (version !== this.revision) return;
      try {
        ui.postFrameCallback(new DisplayedFrame(() => {
          if (version !== this.revision) return;
          try {
            const host = ui.getHostContext() as common.UIAbilityContext;
            if (hasActiveOverlay() || !host.windowStage.getMainWindowSync().isFocused()) {
              this.retry = setTimeout(frame,250);
              return;
            }
            acknowledge();
          } catch (_) { /* A destroyed window cannot acknowledge a reply. */ }
        }));
      } catch (_) { /* No rendered frame. */ }
    };
    frame();
  }
}
