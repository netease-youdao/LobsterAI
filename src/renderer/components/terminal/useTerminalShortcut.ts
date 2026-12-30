import { useEffect } from 'react';

export function useTerminalShortcut(create?: () => void) {
  useEffect(() => {
    if (!create) return;
    const shortcut = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.code !== 'Backquote'
        || event.repeat || event.isComposing || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      void create();
    };
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [create]);
}
