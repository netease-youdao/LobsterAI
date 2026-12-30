import { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { selectEnterpriseAccountContext } from '../../features/enterpriseAccount/selectors';
import { getPurchaseOfferRemainingMs } from '../../services/lowCreditPurchaseOffer';
import { localStore } from '../../services/store';
import type { RootState } from '../../store';
import {
  dismissLowCreditComposerFloat,
  getLowCreditComposerFloatCandidate,
  getLowCreditComposerFloatStorageKey,
  type LowCreditComposerFloatCandidate,
  normalizeLowCreditComposerFloatDismissedKeys,
} from './lowCreditComposerFloatState';

interface LoadedDismissState {
  ownerAccountKey: string;
  keys: string[];
}

export interface LowCreditComposerFloatOptions {
  /**
   * The user is occupied: a turn is running, or a prompt above the composer is
   * waiting for an answer. A float that has not appeared yet waits for a
   * quieter moment.
   */
  deferred: boolean;
  /** The surface cannot host the float at all, such as a read-only history or a hidden input. */
  blocked: boolean;
}

export interface LowCreditComposerFloatState {
  candidate: LowCreditComposerFloatCandidate | null;
  dismiss: () => void;
}

/**
 * Resolves the offer the composer float shows. Both flags come from state the
 * host view already has, so the float appears on its own once they clear.
 *
 * Dismissals are stored per account and per offer window, so a later window of
 * the same campaign can surface again.
 */
export const useLowCreditComposerFloat = (
  { deferred, blocked }: LowCreditComposerFloatOptions,
): LowCreditComposerFloatState => {
  const { isLoggedIn, ownerAccountKey, purchaseOffer } = useSelector((state: RootState) => state.auth);
  const enterpriseAccount = useSelector(selectEnterpriseAccountContext);
  const owner = isLoggedIn && !enterpriseAccount ? ownerAccountKey : null;
  const [loaded, setLoaded] = useState<LoadedDismissState | null>(null);
  const [, refreshTime] = useState(0);
  const writeQueue = useRef(Promise.resolve());
  const shownKeyRef = useRef<string | null>(null);

  const persist = useCallback((account: string, keys: string[]) => {
    writeQueue.current = writeQueue.current
      .then(() => localStore.setItem(getLowCreditComposerFloatStorageKey(account), keys))
      .catch(error => console.warn('[LowCreditComposerFloat] failed to save dismiss state', error));
  }, []);

  useEffect(() => {
    let current = true;
    setLoaded(null);
    if (!owner) return undefined;
    void writeQueue.current
      .then(() => localStore.getItemStrict<unknown>(getLowCreditComposerFloatStorageKey(owner)))
      .catch(error => {
        console.warn('[LowCreditComposerFloat] failed to load dismiss state', error);
        return null;
      })
      .then(value => {
        if (current) {
          setLoaded({ ownerAccountKey: owner, keys: normalizeLowCreditComposerFloatDismissedKeys(value) });
        }
      });
    return () => { current = false; };
  }, [owner]);

  // Re-render once a limited offer expires so the float leaves with it.
  useEffect(() => {
    if (!owner || !purchaseOffer?.expiresAtEpochMs) return undefined;
    const remaining = getPurchaseOfferRemainingMs(purchaseOffer);
    if (remaining <= 0) return undefined;
    const timer = window.setTimeout(() => refreshTime(value => value + 1), remaining + 1);
    return () => window.clearTimeout(timer);
  }, [owner, purchaseOffer]);

  // Not memoized on purpose: the expiry timer above re-renders to re-read the
  // offer against the current time, and a memo keyed on the offer alone would
  // keep serving the candidate it computed before the offer ran out.
  const eligible = blocked || !owner || loaded?.ownerAccountKey !== owner
    ? null
    : getLowCreditComposerFloatCandidate(purchaseOffer, loaded.keys);

  // A float that is already on screen stays through a running turn or an
  // approval prompt: it is a quiet reminder, not a notification, and coming and
  // going would cost the user more than it saves.
  const candidate = deferred && shownKeyRef.current !== eligible?.key ? null : eligible;

  useEffect(() => {
    shownKeyRef.current = candidate?.key ?? null;
  }, [candidate?.key]);

  const dismiss = useCallback(() => {
    if (!owner || !loaded || !candidate) return;
    const keys = dismissLowCreditComposerFloat(loaded.keys, candidate);
    setLoaded({ ownerAccountKey: owner, keys });
    persist(owner, keys);
  }, [candidate, loaded, owner, persist]);

  return { candidate, dismiss };
};
