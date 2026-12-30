// A capture normally finishes during the width animation. A missed compositor
// frame must not leave ResizeObserver updates suspended indefinitely.
const CAPTURE_GRACE_MS = 150;

export function watchWorkbenchSidebarTransition(
  sidebar: HTMLElement | null,
  change: (moving: boolean) => Promise<void>,
) {
  let capture: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  const start = (event: TransitionEvent) => {
    if (event.target !== sidebar || event.propertyName !== 'width') return;
    revision++;
    clearTimeout(timer);
    capture ??= change(true);
  };
  const finish = (event: TransitionEvent) => {
    if (!capture || event.target !== sidebar || event.propertyName !== 'width') return;
    const current = revision;
    const resume = () => {
      if (!capture || current !== revision) return;
      clearTimeout(timer);
      capture = undefined;
      void change(false);
    };
    timer = setTimeout(resume, CAPTURE_GRACE_MS);
    void capture.then(resume, resume);
  };
  sidebar?.addEventListener('transitionrun', start);
  sidebar?.addEventListener('transitionend', finish);
  sidebar?.addEventListener('transitioncancel', finish);
  return () => {
    clearTimeout(timer);
    capture = undefined;
    sidebar?.removeEventListener('transitionrun', start);
    sidebar?.removeEventListener('transitionend', finish);
    sidebar?.removeEventListener('transitioncancel', finish);
  };
}
