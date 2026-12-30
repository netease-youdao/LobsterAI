import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from '@heroicons/react/20/solid';
import { XMarkIcon } from '@heroicons/react/24/outline';
import React from 'react';

import {
  type ActiveToast,
  shouldShowToastCloseButton,
  ToastPlacement,
  ToastTone,
} from './toastQueue';

export {
  type ActiveToast,
  APP_SHOW_TOAST_EVENT,
  DEFAULT_ACTION_TOAST_DURATION_MS,
  DEFAULT_ERROR_TOAST_DURATION_MS,
  DEFAULT_TOAST_DURATION_MS,
  DEFAULT_WARNING_TOAST_DURATION_MS,
  MAX_VISIBLE_TOASTS,
  MIN_RESUME_TOAST_DURATION_MS,
  normalizeToastEventDetail,
  resolveToastDurationMs,
  shouldShowToastCloseButton,
  type ToastEventDetail,
  ToastPlacement,
  ToastTone,
} from './toastQueue';

interface ToastCardProps {
  placement?: ToastPlacement;
  tone?: ToastTone;
  icon?: React.ReactNode;
  message: string;
  closeLabel: string;
  actionLabel?: string;
  onAction?: () => void;
  onClose?: () => void;
  dismissible?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

export interface ToastProps extends ToastCardProps {
  /** Anchors the toast to its nearest positioned ancestor instead of the window. */
  contained?: boolean;
}

const getToneBorderClass = (tone: ToastTone): string => {
  switch (tone) {
    case ToastTone.Error:
      return 'border-destructive/30';
    case ToastTone.Warning:
      return 'border-warning/30';
    default:
      return 'border-border-subtle';
  }
};

const renderToneIcon = (tone: ToastTone): React.ReactNode => {
  switch (tone) {
    case ToastTone.Error:
      return <ExclamationCircleIcon className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />;
    case ToastTone.Warning:
      return <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />;
    case ToastTone.Success:
      return <CheckCircleIcon className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />;
    default:
      return <InformationCircleIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />;
  }
};

const getContainerPositionClass = (placement: ToastPlacement, contained: boolean): string => {
  if (placement === ToastPlacement.Center) {
    return 'top-1/2 -translate-y-1/2';
  }
  return contained ? 'top-3' : 'top-12';
};

const ToastCard: React.FC<ToastCardProps> = ({
  placement = ToastPlacement.Top,
  tone = ToastTone.Info,
  icon,
  message,
  closeLabel,
  actionLabel,
  onAction,
  onClose,
  dismissible,
  onMouseEnter,
  onMouseLeave,
}) => {
  const hasAction = Boolean(actionLabel && onAction);
  const showClose = shouldShowToastCloseButton({
    tone,
    hasAction,
    hasCustomIcon: Boolean(icon),
    dismissible,
    hasOnClose: Boolean(onClose),
  });
  const isError = tone === ToastTone.Error;
  const animationClass = placement === ToastPlacement.Center
    ? 'animate-fade-in'
    : 'animate-fade-in-down';

  return (
    <div
      className={`non-draggable pointer-events-auto w-fit max-w-[min(36rem,calc(100vw-2rem))] rounded-xl border bg-surface/95 px-3 py-2 text-foreground shadow-popover backdrop-blur-md ${getToneBorderClass(tone)} ${animationClass}`}
      data-app-toast="true"
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon ?? renderToneIcon(tone)}
        <div className="min-w-0 flex-1 text-[13px] font-medium leading-snug [overflow-wrap:anywhere]">
          {message}
        </div>
        {hasAction && (
          <button
            type="button"
            onClick={() => {
              onClose?.();
              onAction?.();
            }}
            className="shrink-0 whitespace-nowrap rounded-lg px-2 py-0.5 text-[13px] font-medium text-primary transition-colors hover:bg-primary-muted"
          >
            {actionLabel}
          </button>
        )}
        {showClose && (
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full p-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            aria-label={closeLabel}
            title={closeLabel}
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};

const Toast: React.FC<ToastProps> = ({
  placement = ToastPlacement.Top,
  contained = false,
  ...cardProps
}) => {
  return (
    <div
      className={`pointer-events-none ${contained ? 'absolute' : 'fixed'} left-1/2 z-[10000] w-max max-w-full -translate-x-1/2 px-4 ${getContainerPositionClass(placement, contained)}`}
    >
      <ToastCard placement={placement} {...cardProps} />
    </div>
  );
};

export interface ToastStackProps {
  toasts: readonly ActiveToast[];
  closeLabel: string;
  onDismiss: (id: number) => void;
  onPause?: (id: number) => void;
  onResume?: (id: number) => void;
  contained?: boolean;
}

export const ToastStack: React.FC<ToastStackProps> = ({
  toasts,
  closeLabel,
  onDismiss,
  onPause,
  onResume,
  contained = false,
}) => {
  if (toasts.length === 0) return null;

  const topToasts = toasts.filter((item) => (item.detail.placement ?? ToastPlacement.Top) === ToastPlacement.Top);
  const centerToasts = toasts.filter((item) => item.detail.placement === ToastPlacement.Center);

  const renderGroup = (group: readonly ActiveToast[], placement: ToastPlacement) => {
    if (group.length === 0) return null;
    return (
      <div
        className={`pointer-events-none ${contained ? 'absolute' : 'fixed'} left-1/2 z-[10000] flex w-max max-w-full -translate-x-1/2 flex-col items-center gap-2 px-4 ${getContainerPositionClass(placement, contained)}`}
      >
        {group.map((item) => (
          <ToastCard
            key={item.id}
            placement={placement}
            tone={item.detail.tone}
            message={item.detail.message}
            actionLabel={item.detail.actionLabel}
            onAction={item.detail.onAction}
            dismissible={item.detail.dismissible}
            closeLabel={closeLabel}
            onClose={() => onDismiss(item.id)}
            onMouseEnter={onPause ? () => onPause(item.id) : undefined}
            onMouseLeave={onResume ? () => onResume(item.id) : undefined}
          />
        ))}
      </div>
    );
  };

  return (
    <>
      {renderGroup(topToasts, ToastPlacement.Top)}
      {renderGroup(centerToasts, ToastPlacement.Center)}
    </>
  );
};

export default Toast;
