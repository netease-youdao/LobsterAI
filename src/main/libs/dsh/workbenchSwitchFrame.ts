import { type BrowserWindow, type Event, ImageView, type WebContentsView } from 'electron';

// Never delay navigation for a slow capture. Once captured, keep the still
// through an ordinary switch (often 300–500 ms). The matching reply releases
// it immediately. Only slower loads need the renderer's progress indicator.
const CAPTURE_LIMIT_MS = 48;
const HOLD_LIMIT_MS = 800;

export function holdWorkbenchFrame(
  owner: BrowserWindow,
  view: WebContentsView,
  allowed: () => boolean,
  navigate: () => void,
): () => void {
  const wc = view.webContents;
  const bounds = view.getBounds();
  let image: ImageView | undefined;
  let capturing = true;
  const block = (event: Event) => event.preventDefault();
  wc.on('before-mouse-event', block);
  wc.on('before-input-event', block);

  const resume = () => {
    capturing = false;
    clearTimeout(timer);
    wc.off('before-mouse-event', block);
    wc.off('before-input-event', block);
    view.setVisible(false);
  };
  const release = () => {
    if (capturing) resume();
    clearTimeout(timer);
    if (!image) return;
    view.off('bounds-changed', release);
    if (!owner.isDestroyed()) owner.contentView.removeChildView(image);
    image = undefined;
  };
  const proceed = () => {
    if (!capturing) return;
    resume();
    if (image) timer = setTimeout(release, HOLD_LIMIT_MS);
    navigate();
  };
  let timer = setTimeout(proceed, CAPTURE_LIMIT_MS);
  // Only the outgoing conversation is visible here. Never transfer its pixels
  // to another renderer, put them in a session cache or save them to disk.
  void wc.capturePage().then(frame => {
    if (!capturing || frame.isEmpty() || !allowed()) return;
    const current = view.getBounds();
    if (current.width !== bounds.width || current.height !== bounds.height
      || current.x !== bounds.x || current.y !== bounds.y) return;
    const still = new ImageView();
    still.setImage(frame);
    still.setBounds(bounds);
    owner.contentView.addChildView(still);
    image = still;
    view.once('bounds-changed', release);
  }).catch(() => {}).finally(proceed);
  return release;
}
