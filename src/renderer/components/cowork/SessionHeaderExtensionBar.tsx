import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';

import { BuiltinSessionViewId } from '../../../shared/dshEngine/sessionExtensions';
import { DshWorkbenchOverlay } from '../dsh/DshWorkbenchButton';
import PushPinIcon from '../icons/PushPinIcon';
import {
  type FixedPopoverPlacement,
  resolveFixedPopoverPlacement,
} from './popoverPlacement';
import {
  SessionExtensionLayoutMode,
  type SessionHeaderExtensionLayout,
} from './sessionExtensionViewModel';
import type { SessionWorkbenchState } from './useSessionExtensions';

const POPOVER_DESIRED_WIDTH = 272;
const POPOVER_ESTIMATED_HEIGHT = 200;
const POPOVER_GAP_PX = 6;
const SESSION_HEADER_LEFT_SELECTOR = '[data-session-header-left="true"]';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface SessionHeaderExtensionBarProps {
  sessionId: string;
  layout: SessionHeaderExtensionLayout;
  canOpenWorkbench: boolean;
  workbenchState: SessionWorkbenchState;
  onHeaderWidthChange: (width: number | null) => void;
  onSelectView: (viewId: string) => void;
  onTogglePin: (viewId: string) => void;
  onCloseWorkbench: () => void;
}

export const SessionHeaderExtensionBar: React.FC<SessionHeaderExtensionBarProps> = ({
  sessionId,
  layout,
  canOpenWorkbench,
  workbenchState,
  onHeaderWidthChange,
  onSelectView,
  onTogglePin,
  onCloseWorkbench,
}) => {
  const t = (key: string) => i18nService.t(key);
  const [menuOpen, setMenuOpen] = useState(false);
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMenuOpen(false);
  }, [sessionId]);

  useEffect(() => {
    if (!layout.shouldRender && menuOpen) {
      setMenuOpen(false);
    }
  }, [layout.shouldRender, menuOpen]);

  // Track the left session-header width so wide/medium/compact breakpoints update
  // without synchronous layout thrashing.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const anchor = rootRef.current;
    const headerEl = anchor?.closest<HTMLElement>(SESSION_HEADER_LEFT_SELECTOR)
      ?? document.querySelector<HTMLElement>(SESSION_HEADER_LEFT_SELECTOR);
    if (!headerEl) return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      onHeaderWidthChange(Math.round(width));
    });
    observer.observe(headerEl, { box: 'border-box' });
    return () => {
      observer.disconnect();
    };
  }, [onHeaderWidthChange, layout.shouldRender]);

  const updatePlacement = useCallback(() => {
    const anchorEl = triggerRef.current ?? rootRef.current;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const headerLeftEl = anchorEl.closest<HTMLElement>(SESSION_HEADER_LEFT_SELECTOR);
    const headerLeftRect = headerLeftEl?.getBoundingClientRect();
    const boundary = {
      top: 0,
      bottom: window.innerHeight,
      left: headerLeftRect ? Math.max(0, headerLeftRect.left) : 0,
      right: headerLeftRect ? Math.min(window.innerWidth, headerLeftRect.right) : window.innerWidth,
    };
    setPlacement(resolveFixedPopoverPlacement({
      anchor: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: anchorRect.right,
      },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredWidth: POPOVER_DESIRED_WIDTH,
      estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
      gap: POPOVER_GAP_PX,
      boundary,
      preferredAlign: 'right',
    }));
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!menuOpen) {
      setPlacement(null);
      return undefined;
    }
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  }, [menuOpen, updatePlacement]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node
        && (rootRef.current?.contains(target) || popoverRef.current?.contains(target))
      ) {
        return;
      }
      setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const popoverStyle: React.CSSProperties | undefined = placement
    ? {
        position: 'fixed',
        left: `${placement.left}px`,
        width: `${placement.width}px`,
        ...(placement.bottom !== undefined
          ? { bottom: `${placement.bottom}px` }
          : { top: `${placement.top ?? 0}px` }),
        maxHeight: `${Math.max(140, placement.maxHeight)}px`,
      }
    : undefined;

  const isCompact = layout.layoutMode === SessionExtensionLayoutMode.Compact;
  const isChatActive = layout.effectiveViewId === BuiltinSessionViewId.Chat;
  const switcherLabel = t('coworkSessionViewSwitcherAriaLabel');

  return (
    <>
      {layout.shouldRender && (
        <div
          ref={rootRef}
          data-session-extension-bar="true"
          className="non-draggable relative inline-flex shrink-0 items-center"
        >
          {isCompact ? (
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label={switcherLabel}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={layout.activeViewLabel}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                menuOpen || !isChatActive
                  ? 'border-border bg-surface-raised text-foreground shadow-subtle'
                  : 'border-border/70 bg-surface-raised/80 text-secondary hover:text-foreground'
              }`}
            >
              <span className="max-w-[96px] truncate">{layout.activeViewLabel}</span>
              <ChevronDownIcon className="h-3 w-3 shrink-0 opacity-75" />
            </button>
          ) : (
            <div
              role="tablist"
              aria-label={switcherLabel}
              className="inline-flex h-7 shrink-0 items-center rounded-lg border border-border/70 bg-surface-raised/80 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isChatActive}
                onClick={() => onSelectView(BuiltinSessionViewId.Chat)}
                className={`inline-flex h-6 items-center justify-center rounded-md px-2 text-xs font-medium transition-colors ${
                  isChatActive
                    ? 'bg-background text-foreground shadow-subtle'
                    : 'text-secondary hover:text-foreground'
                }`}
              >
                {layout.chatLabel}
              </button>
              {layout.visibleViews.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  role="tab"
                  aria-selected={view.active}
                  title={view.label}
                  onClick={() => onSelectView(view.id)}
                  className={`inline-flex h-6 items-center justify-center rounded-md px-2 text-xs font-medium transition-colors ${
                    view.active
                      ? 'bg-background text-foreground shadow-subtle'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  <span className="max-w-[116px] truncate">{view.label}</span>
                </button>
              ))}
              {layout.showOverflowTrigger && (
                <>
                  <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80" aria-hidden="true" />
                  <button
                    ref={triggerRef}
                    type="button"
                    onClick={() => setMenuOpen((prev) => !prev)}
                    aria-label={switcherLabel}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    title={t('coworkSessionExtensionViewsSection')}
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-md text-xs transition-colors ${
                      menuOpen
                        ? 'bg-background text-foreground shadow-subtle'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  </button>
                </>
              )}
            </div>
          )}

          {menuOpen && popoverStyle && typeof document !== 'undefined' && createPortal(
            <div
              ref={popoverRef}
              role="menu"
              aria-label={switcherLabel}
              data-session-extension-popover="true"
              style={popoverStyle}
              className="z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-1.5 text-foreground shadow-popover"
            >
              <div className="px-2 py-1 text-[11px] font-medium leading-4 text-muted">
                {t('coworkSessionExtensionViewsSection')}
              </div>
              {isCompact && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isChatActive}
                  onClick={() => {
                    setMenuOpen(false);
                    onSelectView(BuiltinSessionViewId.Chat);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-primary">
                    {isChatActive && <CheckIcon className="h-3.5 w-3.5 stroke-[2.2]" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{layout.chatLabel}</span>
                </button>
              )}
              {layout.allViews.map((view) => {
                const pinLabel = t(view.pinned ? 'coworkSessionExtensionUnpin' : 'coworkSessionExtensionPin');
                return (
                  <div
                    key={view.id}
                    className="group flex items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-surface-raised"
                  >
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={view.active}
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectView(view.id);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground"
                    >
                      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-primary">
                        {view.active && <CheckIcon className="h-3.5 w-3.5 stroke-[2.2]" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{view.label}</span>
                      {view.subtitle && (
                        <span className="max-w-[116px] shrink-0 truncate text-[11px] text-muted">
                          {view.subtitle}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onTogglePin(view.id);
                      }}
                      aria-pressed={view.pinned}
                      aria-label={pinLabel}
                      title={pinLabel}
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-background/80 ${
                        view.pinned
                          ? 'text-primary'
                          : 'text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground'
                      }`}
                    >
                      <PushPinIcon filled={view.pinned} className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>,
            document.body,
          )}
        </div>
      )}

      {workbenchState.open && canOpenWorkbench && (
        <DshWorkbenchOverlay
          sessionId={sessionId}
          initialTabId={workbenchState.initialTabId}
          close={onCloseWorkbench}
        />
      )}
    </>
  );
};

export default SessionHeaderExtensionBar;
