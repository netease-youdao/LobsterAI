import type { ReactNode } from 'react';

import { i18nService } from '@/services/i18n';

import PushPinIcon from '../icons/PushPinIcon';

interface Props {
  label: string;
  icon: ReactNode;
  badge?: ReactNode;
  pinned: boolean;
  disabled: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
}

// A tool has one launch target. Its pin moves it between More and the guide.
export function ArtifactToolButton({ label, icon, badge, pinned, disabled, onOpen, onTogglePin }: Props) {
  const pinLabel = i18nService.t(pinned ? 'artifactNewTabUnpin' : 'artifactNewTabPin').replace('{name}', label);
  return (
    <div className={`group flex min-w-0 items-center text-foreground ${pinned
      ? 'h-11 rounded-xl border border-border/60 bg-surface-raised/80 hover:border-foreground/15 dark:bg-surface'
      : 'h-8 rounded-lg hover:bg-surface-raised dark:hover:bg-surface'}`}>
      <button type="button" title={label} disabled={disabled} onClick={onOpen}
        className={`flex h-full min-w-0 flex-1 items-center gap-2 text-left text-[13px] disabled:opacity-50 ${pinned
          ? 'rounded-l-xl pl-3' : 'rounded-l-lg pl-2.5'}`}>
        {icon}
        <span className="truncate">{label}</span>
        {badge}
      </button>
      <button type="button" title={pinLabel} aria-label={pinLabel} aria-pressed={pinned}
        onClick={onTogglePin} disabled={disabled}
        className={`mx-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-foreground/5 hover:text-primary focus-visible:text-primary disabled:opacity-50 ${pinned
          ? 'text-secondary' : 'text-muted'}`}>
        <PushPinIcon filled={pinned} className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
