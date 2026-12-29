import React, { useEffect } from 'react';

import type { PromptAnalyticsSurface } from '../../../shared/analytics/constants';
import LowCreditComposerFloatPill from './LowCreditComposerFloatPill';
import { useLowCreditComposerFloat } from './useLowCreditComposerFloat';

interface LowCreditComposerFloatProps {
  /** A turn is running or a prompt needs an answer: hold back a float that has not appeared yet. */
  deferred: boolean;
  /** The surface cannot host the float at all. */
  blocked: boolean;
  surface: PromptAnalyticsSurface;
  /** Lets the host move the scroll-to-bottom control out of the float's way. */
  onVisibleChange?: (visible: boolean) => void;
}

/**
 * Pins the low-credit pill above the input area while the account holds a live
 * discount and its balance is at or below the server threshold. The host is
 * the input area itself and the pill is absolutely positioned above it, so
 * showing it moves nothing: the conversation keeps its height, the composer
 * stays where it was, and docks inside the input area sit below the pill.
 */
const LowCreditComposerFloat: React.FC<LowCreditComposerFloatProps> = ({
  deferred,
  blocked,
  surface,
  onVisibleChange,
}) => {
  const { candidate, dismiss } = useLowCreditComposerFloat({ deferred, blocked });
  const visible = candidate !== null;

  useEffect(() => {
    onVisibleChange?.(visible);
    return () => onVisibleChange?.(false);
  }, [onVisibleChange, visible]);

  if (!candidate) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-full z-10 flex justify-center pb-2">
      <LowCreditComposerFloatPill candidate={candidate} surface={surface} onDismiss={dismiss} />
    </div>
  );
};

export default LowCreditComposerFloat;
