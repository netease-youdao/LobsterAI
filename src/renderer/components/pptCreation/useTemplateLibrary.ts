import { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import type { PptPreparedFile } from '../../../shared/pptCreation/constants';
import { TemplateAction, type TemplateRequest, type TemplateSnapshot } from '../../../shared/pptCreation/library';
import { TemplateSelection } from '../../services/pptTemplateSelection';
import type { RootState } from '../../store';
import { selectHomeDirectory } from '../../store/selectors/homeDirectory';

export function useTemplateLibrary(enabled: boolean) {
  const owner = useSelector((s: RootState) => s.auth.ownerAccountKey);
  const epoch = useSelector((s: RootState) => s.auth.accountGeneration);
  const project = useSelector(selectHomeDirectory);
  const key = JSON.stringify([owner, epoch, project, enabled]);
  const request = useRef(0);
  const [result, setResult] = useState<{ key: string; snapshot?: TemplateSnapshot; error?: boolean; busy?: boolean }>();
  const [selected, select] = useState<{ key: string; value: string }>();
  const state = result?.key === key ? result : undefined;
  const available = !!(enabled && owner && typeof window !== 'undefined' && window.electron?.pptCreation?.library);
  const run = useCallback(async (data: Omit<TemplateRequest, 'owner' | 'project'>) => {
    if (!available || !owner) return;
    const index = ++request.current;
    setResult(prev => ({ key, busy: true, snapshot: prev?.key === key ? prev.snapshot : undefined }));
    try {
      const snapshot = await window.electron.pptCreation.library({ ...data, owner, project });
      if (index === request.current) {
        setResult({ key, snapshot: { ...snapshot, file: undefined } });
        return snapshot;
      }
    } catch {
      if (index === request.current) setResult(prev => ({ key, error: true, snapshot: prev?.key === key ? prev.snapshot : undefined }));
    }
  }, [available, key, owner, project]);
  useEffect(() => {
    const invalidate = () => { ++request.current; };
    if (available) void run({ action: TemplateAction.List });
    return invalidate;
  }, [available, run]);
  return {
    key, project, available, snapshot: state?.snapshot, busy: available && (!state || state.busy), error: state?.error,
    selection: selected?.key === key ? selected.value : undefined,
    select: (value: string) => select({ key, value }), run,
  };
}

export type TemplateLibrary = ReturnType<typeof useTemplateLibrary>;

export function useRevisionFile(library: TemplateLibrary, id: string) {
  const { run } = library;
  const revision = library.snapshot?.revisions.find(r => TemplateSelection.Library + r.id === id);
  const { id: revisionId, scope } = revision ?? {};
  const [preview, setPreview] = useState<{ revision: string; file: PptPreparedFile }>();
  useEffect(() => {
    setPreview(undefined);
    if (!revisionId || !scope) return;
    let active = true;
    void run({ action: TemplateAction.Read, scope, id: revisionId }).then(snapshot => {
      if (active && snapshot?.file) setPreview({ revision: revisionId, file: snapshot.file });
    });
    return () => { active = false; };
  }, [revisionId, scope, run]);
  const file = preview?.revision === revision?.id ? preview?.file : undefined;
  return { revision, file };
}
