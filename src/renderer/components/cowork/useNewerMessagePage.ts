import { useCallback, useLayoutEffect, useRef } from 'react';

import { coworkService } from '../../services/cowork';

export function useNewerMessagePage(sessionId: string | undefined, nextOffset: number) {
  const pendingNewerPageRef = useRef<{ sessionId: string; nextOffset: number } | null>(null);

  // Redux can commit the appended page before its promise settles. Release the
  // old offset before the viewport effect checks whether another page fits.
  useLayoutEffect(() => {
    const pending = pendingNewerPageRef.current;
    if (pending && (pending.sessionId !== sessionId || pending.nextOffset !== nextOffset)) {
      pendingNewerPageRef.current = null;
    }
  }, [sessionId, nextOffset]);

  const loadNewerMessages = useCallback(async () => {
    if (!sessionId || pendingNewerPageRef.current) return;
    const request = { sessionId, nextOffset };
    pendingNewerPageRef.current = request;
    try {
      await coworkService.loadNewerMessages(sessionId);
    } catch (error) {
      console.warn(`[CoworkSessionDetail] failed to load newer messages for session ${sessionId}.`, error);
    } finally {
      if (pendingNewerPageRef.current === request) pendingNewerPageRef.current = null;
    }
  }, [sessionId, nextOffset]);

  return { pendingNewerPageRef, loadNewerMessages };
}
