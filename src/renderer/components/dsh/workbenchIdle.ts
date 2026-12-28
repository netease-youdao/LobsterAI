import type { WorkbenchApi } from '../../../shared/dshEngine/workbench';

export const HOME_IDLE_MS = 30_000;

// "Hidden" alone also covers modals and transient switches. The caller
// installs this watcher only on Home and cancels it on any route change.
export function watchIdlePreview(
  api: Pick<WorkbenchApi, 'warmPreview' | 'releaseIdlePreview'>,
  warmed: () => boolean,
  setWarmed: (ready: boolean) => void,
) {
  let current = true;
  let timer: number;
  const schedule = () => {
    timer = window.setTimeout(() => {
      if (!current || !warmed() || typeof api.releaseIdlePreview !== 'function') return;
      void api.releaseIdlePreview().then(released => {
        if (!released || !current || !warmed()) return;
        setWarmed(false);
        document.addEventListener('pointerover', onIntent);
        document.addEventListener('focusin', onIntent);
      }).catch(() => {});
    }, HOME_IDLE_MS);
  };
  const stopIntent = () => {
    document.removeEventListener('pointerover', onIntent);
    document.removeEventListener('focusin', onIntent);
  };
  const onIntent = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.closest('aside [role="treeitem"]')) return;
    stopIntent();
    void api.warmPreview().then(ok => {
      if (current && ok) {
        setWarmed(true);
        schedule();
      }
    }).catch(() => {});
  };
  schedule();
  return () => {
    current = false;
    window.clearTimeout(timer);
    stopIntent();
  };
}
