import { display, window } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';

// Match Android AdaptiveOrientationActivity using the active display, even in a narrow window.
export class AdaptiveOrientation {
  private main?: window.Window;
  private generation = 0;
  private applied?: window.Orientation;
  private pending = false;
  private queued?: window.Orientation;
  private listeners: Array<() => void> = [];

  private observe(subscribe: () => void, unsubscribe: () => void): void {
    try {
      subscribe();
      this.listeners.push(unsubscribe);
    } catch (_) {
      // One unsupported event must not disable other observers.
      console.warn('Unable to observe an orientation change');
    }
  }

  attach(main: window.Window): void {
    this.detach();
    this.main = main;
    const generation = this.generation;
    const changed = (): void => {
      if (generation === this.generation) this.evaluate();
    };
    // windowStatusChange can arrive before the window properties reflect the transition.
    const statusChanged = (status: window.WindowStatusType): void => {
      if (generation === this.generation) this.evaluate(status);
    };
    this.observe(() => display.on('change', changed), () => display.off('change', changed));
    this.observe(() => main.on('windowSizeChange', changed), () => main.off('windowSizeChange', changed));
    this.observe(() => main.on('windowStatusChange', statusChanged), () => main.off('windowStatusChange', statusChanged));
    if (deviceInfo.sdkApiVersion >= 14) {
      const moved = (id: number): void => {
        if (generation === this.generation) this.evaluate(undefined, id);
      };
      this.observe(() => main.on('displayIdChange', moved), () => main.off('displayIdChange', moved));
    }
    try {
      // The hinge changes first. Re-read the active panel when its display mode changes.
      if (display.isFoldable()) {
        this.observe(() => display.on('foldDisplayModeChange', changed), () => display.off('foldDisplayModeChange', changed));
      }
    } catch (_) { /* Display and configuration changes still refresh the policy. */ }
    this.refresh();
  }

  detach(): void {
    this.generation++;
    this.main = undefined;
    this.applied = undefined;
    this.pending = false;
    this.queued = undefined;
    for (const unsubscribe of this.listeners) {
      try { unsubscribe(); } catch (_) { /* The window may already be destroyed. */ }
    }
    this.listeners = [];
  }

  refresh(): void {
    if (this.main && !this.pending) {
      try { this.applied = this.main.getPreferredOrientation(); }
      catch (_) { /* An initializing window may not expose a preference yet. */ }
    }
    this.evaluate();
  }

  private evaluate(status?: window.WindowStatusType, displayId?: number): void {
    const main = this.main;
    if (!main) return;
    try {
      const mode = status ?? main.getWindowStatus();
      let next = window.Orientation.AUTO_ROTATION_RESTRICTED;
      if (mode !== window.WindowStatusType.FLOATING && mode !== window.WindowStatusType.SPLIT_SCREEN) {
        const screen = display.getDisplayByIdSync(displayId ?? main.getWindowProperties().displayId);
        const large = screen.densityPixels > 0 && Math.min(screen.width, screen.height) >= 600 * screen.densityPixels;
        if (!large) next = window.Orientation.PORTRAIT;
      }
      if (this.pending) this.queued = next;
      else if (this.applied !== next) this.apply(main, next);
    } catch (_) {
      // During a display switch the old display ID can briefly be invalid.
    }
  }

  private async apply(main: window.Window, next: window.Orientation): Promise<void> {
    const generation = this.generation;
    this.pending = true;
    try {
      await main.setPreferredOrientation(next);
      if (generation === this.generation) this.applied = next;
    } catch (_) {
      if (generation === this.generation) this.applied = undefined;
    } finally {
      if (generation === this.generation) {
        this.pending = false;
        const queued = this.queued;
        this.queued = undefined;
        if (queued !== undefined && queued !== this.applied) this.apply(main, queued);
      }
    }
  }
}
