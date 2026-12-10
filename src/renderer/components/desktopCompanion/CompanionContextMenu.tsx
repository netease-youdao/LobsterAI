// The quick panel's menus use the app theme; read the same tokens.
import '../../theme/css/themes.css';

import { CheckIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useLayoutEffect, useRef, useState } from 'react';

import type { DesktopCompanionState } from '../../../shared/desktopCompanion/constants';
import {
  COMPANION_CONTEXT_MENU_ROOT,
  type CompanionContextMenuItem,
  CompanionContextMenuSize,
  type CompanionContextMenuState,
} from '../../../shared/desktopCompanion/contextMenu';
import type { CompanionPoint } from '../../../shared/desktopCompanion/geometry';
import { observeCompanionTheme } from './companionTheme';

/** Keeps a submenu open while the pointer crosses other items on its way there. */
const SUBMENU_CLOSE_DELAY_MS = 250;

interface MenuCardProps {
  items: CompanionContextMenuItem[];
  at: CompanionPoint;
  width: number;
  active: number;
  /** The item whose submenu is open. */
  expanded?: number;
  onItemEnter(index: number): void;
  onItemClick(index: number): void;
  onEnter?(): void;
  onLeave(): void;
}

function MenuCard({ items, at, width, active, expanded = -1, onItemEnter, onItemClick, onEnter, onLeave }: MenuCardProps) {
  const choices = items.some(item => item.checked !== undefined);
  return (
    <div
      className="ctx-card"
      role="menu"
      style={{ left: at.x, top: at.y, width, maxHeight: `calc(100% - ${at.y}px - 4px)`, overflowY: 'auto' }}
      // Keep focus on the surface, which handles the keyboard for both cards.
      onMouseDown={event => event.preventDefault()}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {items.map((item, index) => (
        <React.Fragment key={item.id}>
          {item.divided && <div className="ctx-divider" role="separator" />}
          <button
            type="button"
            tabIndex={-1}
            className="ctx-item"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            aria-expanded={item.submenu ? expanded === index : undefined}
            data-active={active === index}
            onMouseEnter={() => onItemEnter(index)}
            onClick={() => onItemClick(index)}
          >
            <span className="ctx-label">{item.label}</span>
            {item.submenu && <ChevronRightIcon className="ctx-chevron" />}
            {choices && <span className="ctx-check">{item.checked && <CheckIcon />}</span>}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
}

function ContextMenu({ menu }: { menu: CompanionContextMenuState }) {
  const api = window.electron.desktopCompanion;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const [branch, setBranch] = useState<number[]>([]);
  const [focus, setFocus] = useState({ depth: 0, index: -1 });
  const cards = [{ id: COMPANION_CONTEXT_MENU_ROOT as string, items: menu.items }];
  for (const index of branch) {
    const owner = cards[cards.length - 1].items[index];
    if (!owner?.submenu?.length || !menu.cards[owner.id]) break;
    cards.push({ id: owner.id, items: owner.submenu });
  }

  useLayoutEffect(() => {
    surfaceRef.current?.focus();
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void api.contextMenuReady(menu.id).then(shown => { if (shown) surfaceRef.current?.focus(); })
          .catch(error => console.error('[CompanionContextMenu] Failed to show the menu', error));
      });
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(closeTimer.current); };
  }, [api, menu.id]);

  const highlight = (depth: number, index: number) => setFocus({ depth, index });
  const enter = (depth: number, index: number, keyboard: boolean) => {
    clearTimeout(closeTimer.current);
    const item = cards[depth].items[index];
    if (!item.submenu?.length) {
      void api.runContextMenuItem(item.id).catch(error => console.error('[CompanionContextMenu] Menu action failed', error));
      return;
    }
    setBranch([...branch.slice(0, depth), index]);
    if (keyboard) highlight(depth + 1, Math.max(0, item.submenu.findIndex(choice => choice.checked)));
    else highlight(depth, index);
  };
  const hover = (depth: number, index: number) => {
    clearTimeout(closeTimer.current);
    if (cards[depth].items[index].submenu?.length) { enter(depth, index, false); return; }
    highlight(depth, index);
    if (branch.length > depth) closeTimer.current = setTimeout(() => setBranch(prev => prev.slice(0, depth)), SUBMENU_CLOSE_DELAY_MS);
  };
  const back = () => {
    if (!branch.length) { void api.dismissContextMenu(); return; }
    const depth = branch.length - 1;
    highlight(depth, branch[depth]);
    setBranch(branch.slice(0, depth));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    clearTimeout(closeTimer.current);
    const depth = Math.min(focus.depth, cards.length - 1);
    const items = cards[depth].items;
    const index = focus.index;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const next = index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length;
        setBranch(branch.slice(0, depth));
        highlight(depth, next);
        surfaceRef.current?.querySelectorAll('[role="menu"]')[depth]?.querySelectorAll('button')[next]?.scrollIntoView({ block: 'nearest' });
        break;
      }
      case 'ArrowRight':
        if (items[index]?.submenu) enter(depth, index, true);
        break;
      case 'ArrowLeft':
        if (branch.length) back();
        break;
      case 'Escape': back(); break;
      case 'Enter':
      case ' ':
        if (items[index]) enter(depth, index, true);
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={surfaceRef} className="ctx-surface" tabIndex={-1} onKeyDown={onKeyDown}
      onMouseDown={event => { if (event.target === event.currentTarget) void api.dismissContextMenu(); }}
      onContextMenu={event => event.preventDefault()}>
      {cards.map((card, depth) => (
        <MenuCard key={card.id} items={card.items} at={menu.cards[card.id]}
          width={depth === 0 ? CompanionContextMenuSize.Width : CompanionContextMenuSize.SubmenuWidth}
          active={focus.depth === depth ? focus.index : branch[depth] ?? -1} expanded={branch[depth]}
          onItemEnter={index => hover(depth, index)} onItemClick={index => enter(depth, index, false)}
          onEnter={() => clearTimeout(closeTimer.current)}
          onLeave={() => { if (branch.length === depth) highlight(depth, -1); }} />
      ))}
    </div>
  );
}

/** The orb's right-click menu on macOS, drawn in a panel that also shows over full-screen apps. */
export default function CompanionContextMenu({ state }: { state: DesktopCompanionState }) {
  // Follow the main window's theme, like the quick panel, before the first menu paints.
  useLayoutEffect(() => observeCompanionTheme(), []);
  if (!state.contextMenu) return null;
  return <ContextMenu key={state.contextMenu.id} menu={state.contextMenu} />;
}
