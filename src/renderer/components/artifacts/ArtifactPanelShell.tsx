import type React from 'react';

interface Props {
  projected: boolean;
  diff: boolean;
  isPanelExpanded: boolean;
  constrainedPanelWidth: number;
  constrainedMaxPanelWidth: number;
  panelIsResizing: boolean;
  handleResizeStart: React.PointerEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}

/** DSH already owns the divider and dimensions in projected tabs. */
export function ArtifactPanelShell({
  projected, diff, isPanelExpanded, constrainedPanelWidth, constrainedMaxPanelWidth,
  panelIsResizing, handleResizeStart, children,
}: Props) {
  if (projected) {
    return (
      <div data-artifact-tab-body="" className={`relative flex h-full min-w-0 flex-1 flex-col overflow-hidden ${
        diff ? 'bg-white dark:bg-[#181818]' : 'bg-background'
      }`}>
        {children}
      </div>
    );
  }
  return (
    <>
      {/* Drag handle */}
      {!isPanelExpanded && (
        <div
          key="artifact-panel-resize-handle"
          role="separator"
          aria-orientation="vertical"
          className="group relative z-[35] h-full w-1 shrink-0 touch-none cursor-col-resize select-none"
          onPointerDown={handleResizeStart}
        >
          <span aria-hidden="true" className="absolute inset-y-0 -right-[3px] left-0" />
          <div
            className={`pointer-events-none absolute inset-y-0 -right-px w-[2px] transition-colors duration-150 ${
              panelIsResizing
                ? 'bg-foreground/25 dark:bg-foreground/30'
                : 'bg-transparent group-hover:bg-foreground/15 dark:group-hover:bg-foreground/20'
            }`}
          />
        </div>
      )}
      {/* The key preserves the preview subtree when the preceding drag handle is removed. */}
      <aside
        key="artifact-panel-content"
        data-artifact-tab-body=""
        style={isPanelExpanded
          ? { width: '100%', maxWidth: 'none' }
          : { width: constrainedPanelWidth, maxWidth: constrainedMaxPanelWidth }}
        className={`${diff ? 'bg-white dark:bg-[#181818]' : 'bg-background'} flex flex-col h-full overflow-hidden relative ${
          isPanelExpanded ? 'min-w-0 flex-1' : 'shrink border-l border-border'
        }`}
      >
        {!isPanelExpanded && panelIsResizing && (
          <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />
        )}
        {children}
      </aside>
    </>
  );
}
