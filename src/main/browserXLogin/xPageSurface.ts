import type { CDPSession, Page } from 'playwright-core';

import { XInput, type XPageInput } from '../../shared/browserWebAccess/xLogin';

const PageCommand = {
  Start: 'Page.startScreencast',
  Stop: 'Page.stopScreencast',
  Frame: 'Page.screencastFrame',
  Acknowledge: 'Page.screencastFrameAck',
} as const;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));

// Only the post-login X page is presented. The renderer receives pixels, never
// a debugger connection, arbitrary JavaScript execution or a browser profile.
export class XPageSurface {
  private visible = false;
  private zoom = 1;
  private revision = 0;
  private size = { width: 980, height: 760 };

  constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
    private readonly sendFrame: (jpeg: string) => void,
  ) {
    cdp.on(PageCommand.Frame, ({ data, sessionId }) => {
      if (this.visible) {
        this.revision++;
        this.sendFrame(data);
      }
      void cdp.send(PageCommand.Acknowledge, { sessionId }).catch(() => {});
    });
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.revision++;
    const operation = visible
      ? this.cdp.send(PageCommand.Start, { format: 'jpeg', quality: 86 })
      : this.cdp.send(PageCommand.Stop);
    void operation.catch(() => {});
  }

  get zoomFactor(): number {
    return this.zoom;
  }

  async resize(zoom = this.zoom): Promise<void> {
    this.zoom = zoom;
    await this.page.setViewportSize({
      width: clamp(this.size.width / zoom, 280, 2560),
      height: clamp(this.size.height / zoom, 160, 1600),
    });
    // The first stream event can precede React subscribing. A static page may
    // never repaint. Seed it after layout, without replacing any newer frame.
    if (this.visible) {
      const revision = ++this.revision;
      const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 86 });
      if (this.visible && revision === this.revision) this.sendFrame(data);
    }
  }

  async input(event: XPageInput): Promise<void> {
    if (event.kind === XInput.Viewport) {
      if (!Number.isFinite(event.width) || !Number.isFinite(event.height)) return;
      this.size = { width: event.width, height: event.height };
      return this.resize();
    }
    if (!this.visible) return;
    const viewport = this.page.viewportSize();
    if (!viewport) return;
    switch (event.kind) {
      case XInput.Click:
        if (event.x >= 0 && event.x < 1 && event.y >= 0 && event.y < 1) {
          await this.page.mouse.click(event.x * viewport.width, event.y * viewport.height);
        }
        break;
      case XInput.Scroll:
        if (Number.isFinite(event.dx) && Number.isFinite(event.dy)) {
          await this.page.mouse.wheel(clamp(event.dx, -3000, 3000), clamp(event.dy, -3000, 3000));
        }
        break;
      case XInput.Text:
        if (typeof event.text === 'string' && event.text.length <= 16_384) {
          await this.page.keyboard.insertText(event.text);
        }
        break;
      case XInput.Key:
        if (typeof event.key === 'string' && /^(?:Enter|Tab|Escape|Backspace|Delete|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(event.key)) {
          await this.page.keyboard.press(event.key);
        }
        break;
    }
  }
}
