import { useLayoutEffect, useRef } from 'react';

import { type RootState, store } from '../../store';
import { setDraftPrompt, setSteerDraft } from '../../store/slices/coworkSlice';

// Preserve the last edit when navigation unmounts an input before its debounce.
// A submit, an external draft update or an account switch invalidates this write.
export function usePromptDraftCommit(
  key: string | undefined | null,
  text: string,
  stored: string,
  generation: RootState['auth']['accountGeneration'],
  steer = false,
) {
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => {
    pending.current?.();
    pending.current = null;
  }, [key, generation]);

  useLayoutEffect(() => {
    pending.current = null;
    if (!key || text === stored) return;
    const commit = () => {
      pending.current = null;
      const { auth, cowork } = store.getState();
      const drafts = steer ? cowork.steerDrafts : cowork.draftPrompts;
      if (generation !== auth.accountGeneration || (drafts[key] ?? '') !== stored) return;
      const save = steer ? setSteerDraft : setDraftPrompt;
      store.dispatch(save({ sessionId: key, draft: text }));
    };
    pending.current = commit;
    const timer = window.setTimeout(commit, 300);
    return () => window.clearTimeout(timer);
  }, [key, text, stored, generation, steer]);
  return () => pending.current?.();
}
