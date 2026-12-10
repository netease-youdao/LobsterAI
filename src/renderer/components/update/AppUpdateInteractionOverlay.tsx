import React, { useEffect, useRef } from 'react';

interface AppUpdateInteractionOverlayProps {
  children: React.ReactNode;
}

const AppUpdateInteractionOverlay: React.FC<AppUpdateInteractionOverlayProps> = ({ children }) => {
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const previousActiveElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const keepFocusInsideOverlay = (event: FocusEvent) => {
      if (event.target instanceof Node && !overlay.contains(event.target)) {
        overlay.focus({ preventScroll: true });
      }
    };

    overlay.focus({ preventScroll: true });
    document.addEventListener('focusin', keepFocusInsideOverlay, true);

    return () => {
      document.removeEventListener('focusin', keepFocusInsideOverlay, true);
      if (previousActiveElement?.isConnected) {
        previousActiveElement.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div
      ref={overlayRef}
      data-skin-update-overlay="true"
      className="fixed inset-0 z-[100] flex cursor-wait flex-col bg-[var(--lobster-sidebar-bg)] outline-none dark:bg-background"
      tabIndex={-1}
    >
      <div className="draggable h-9 w-full shrink-0" aria-hidden="true" />
      <div className="non-draggable flex min-h-0 w-full flex-1 cursor-default items-center justify-center px-5 pb-8 pt-2">
        {children}
      </div>
    </div>
  );
};

export default AppUpdateInteractionOverlay;
