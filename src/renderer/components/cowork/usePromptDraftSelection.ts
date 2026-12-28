import { type RefObject, useLayoutEffect, useRef } from 'react';

import { store } from '../../store';

interface DraftPosition {
  length: number;
  start: number;
  end: number;
  direction: HTMLTextAreaElement['selectionDirection'];
  scrollTop: number;
}

const positions = new Map<string, DraftPosition>();
const MAX_POSITIONS = 64;
let owner: number | undefined;

// Capture on navigation after usePromptDraftCommit flushes. Keep only offsets,
// never the text, and never focus a field while the user is in a different pane.
export function usePromptDraftSelection(
  input: RefObject<HTMLTextAreaElement | null>,
  key: string,
  generation: number,
  value: string,
  stored: string,
  steering: boolean,
) {
  const restore = useRef<DraftPosition | undefined>(undefined);
  useLayoutEffect(() => {
    if (owner !== generation) {
      positions.clear();
      owner = generation;
    }
    if (steering) return;
    const field = input.current;
    restore.current = positions.get(key);
    positions.delete(key);
    return () => {
      restore.current = undefined;
      const { auth, cowork } = store.getState();
      if (!field || !field.value || generation !== auth.accountGeneration
        || field.value !== cowork.draftPrompts[key]) return;
      positions.set(key, {
        length: field.value.length,
        start: field.selectionStart,
        end: field.selectionEnd,
        direction: field.selectionDirection,
        scrollTop: field.scrollTop,
      });
      if (positions.size > MAX_POSITIONS) positions.delete(positions.keys().next().value!);
    };
  }, [input, key, generation, steering]);

  useLayoutEffect(() => {
    const saved = restore.current;
    const field = input.current;
    if (!saved || !field || value !== stored || steering) return;
    restore.current = undefined;
    if (saved.length !== field.value.length) return;
    field.setSelectionRange(saved.start, saved.end, saved.direction);
    field.scrollTop = saved.scrollTop;
  }, [input, value, stored, key, generation, steering]);
}
