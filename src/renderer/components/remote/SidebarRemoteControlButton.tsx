import React from 'react';

import { SIDEBAR_HEADER_TOOLTIP_BUBBLE_CLASS_NAME } from '../agentSidebar/sidebarHeaderTooltip';
import RemoteControlIcon from '../icons/RemoteControlIcon';
import Tooltip, { TooltipAlign, TooltipPosition } from '../ui/Tooltip';

interface SidebarRemoteControlButtonProps {
  isOpen: boolean;
  showNewBadge: boolean;
  title: string;
  guideHint?: string;
  className?: string;
  onClick: () => void;
}

const SidebarRemoteControlButton = React.forwardRef<HTMLButtonElement, SidebarRemoteControlButtonProps>(({
  isOpen,
  showNewBadge,
  title,
  guideHint,
  className = '',
  onClick,
}, ref) => (
  <Tooltip
    className="shrink-0"
    position={TooltipPosition.Top}
    align={TooltipAlign.Center}
    portal
    disabled={isOpen}
    bubbleClassName={SIDEBAR_HEADER_TOOLTIP_BUBBLE_CLASS_NAME}
    content={(
      <span className="inline-flex items-center gap-1.5">
        <span>{title}</span>
        {guideHint && (
          <>
            <span className="text-white/40" aria-hidden="true">·</span>
            <span className="text-white/80">{guideHint}</span>
          </>
        )}
      </span>
    )}
  >
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      className={`relative ${className} ${isOpen ? 'bg-primary-muted text-primary' : ''}`}
      aria-label={guideHint ? `${title} · ${guideHint}` : title}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
    >
      <RemoteControlIcon className="h-[18px] w-[18px]" />
      {showNewBadge && (
        <span
          data-remote-control-badge="true"
          className="pointer-events-none absolute right-[4px] top-[4px] h-[7px] w-[7px] rounded-full bg-red-500 ring-2 ring-[var(--lobster-sidebar-bg)]"
          aria-hidden="true"
        />
      )}
    </button>
  </Tooltip>
));

SidebarRemoteControlButton.displayName = 'SidebarRemoteControlButton';

export default SidebarRemoteControlButton;
