import type { CoworkSessionSource } from '../../../shared/cowork/constants';
import { validPluginPanel } from '../../../shared/dshEngine/pluginPanel';
import { isUnifiedRightSidebarEnabled } from '../../../shared/dshEngine/rightSidebarSlots';
import { isTranscriptView, resolveTranscriptView } from '../../../shared/dshEngine/transcriptView';
import { PreviewAction, type PreviewCatalog, type PreviewRequest, type PreviewShortcut, WorkbenchColors } from '../../../shared/dshEngine/workbench';
import type { CoworkStore } from '../../coworkStore';
import type { DshBootstrap } from './dshBootstrap';

function validShortcut(input: PreviewShortcut) {
  return !!input && Object.values(PreviewAction).includes(input.action)
    && typeof input.key === 'string' && input.key.length > 0 && input.key.length <= 24
    && [input.ctrl, input.alt, input.meta, input.shift, input.commandOrControl].every(v => typeof v === 'boolean');
}

export function validPreviewRequest(value: unknown): value is PreviewRequest {
  const input = value as Partial<PreviewRequest> | null;
  return !!input && typeof input.viewId === 'string'
    && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.viewId)
    && typeof input.top === 'number' && Number.isFinite(input.top) && input.top >= 0 && input.top <= 240
    && typeof input.left === 'number' && Number.isFinite(input.left) && input.left >= 0 && input.left <= 1024
    && typeof input.bottom === 'number' && Number.isFinite(input.bottom) && input.bottom >= 0
    && (input.right === undefined || (Number.isFinite(input.right) && input.right >= 0))
    && (input.shortcuts === undefined || (Array.isArray(input.shortcuts)
      && input.shortcuts.length <= 12 && input.shortcuts.every(validShortcut)))
    && typeof input.nativeInput === 'boolean' && (input.nativeInput || !!input.currentSessionId)
    && (input.panel === undefined || (!input.staged && !input.nativeInput && validPluginPanel(input.panel)))
    && (input.staged === undefined || (typeof input.staged === 'boolean' && !(input.staged && input.nativeInput)))
    && (input.currentSessionId === undefined || (typeof input.currentSessionId === 'string'
      && input.currentSessionId.length > 0 && input.currentSessionId.length <= 256))
    && (input.transcriptView === undefined || isTranscriptView(input.transcriptView))
    && typeof input.dark === 'boolean' && typeof input.language === 'string' && /^(zh|en)$/.test(input.language);
}

// Shared by product-owned commands, screen previews and sandboxed plugin views.
// An untrusted renderer supplies only a local ID, never a Host session or grant.
export function visibleDshSession(
  store: CoworkStore, bootstrap: DshBootstrap, canView: (id: string) => boolean,
  allows: (source?: CoworkSessionSource | null) => boolean,
) {
  const { localDshBindingStore: bindings, runtimeAdapter } = bootstrap;
  return (localId: string) => {
    const owner = store.remoteCreationOwner();
    const row = store.getVisibleSidebarSession(localId, owner);
    if (!row || row.readOnlyHistory || !allows(row.source) || !canView(localId)
      || bindings.pendingAgentIds?.(localId)
      || !store.getVisibleAgent(row.agentId, owner)?.enabled) return;
    const id = bindings.getByCoworkSessionId(localId)?.dshSessionId;
    if (!id || bindings.isExcludedSession(id) || runtimeAdapter.isInternalDshSession(id)
      || bindings.getByDshSessionId(id)?.coworkSessionId !== localId
      || runtimeAdapter.resolveExistingDshSessionId(localId) !== id) return;
    return { id, agentId: row.agentId };
  };
}

export function buildPreviewCatalog(
  store: CoworkStore,
  bootstrap: DshBootstrap,
  canView: (id: string) => boolean,
  { language, dark, currentSessionId, left, nativeInput, shortcuts, palette, transcriptView, panel }: PreviewRequest,
  allows: (source?: CoworkSessionSource | null) => boolean = () => true,
) {
  // Only grant access to the selected task or a draft adopted by this view.
  // The existing LobsterAI sidebar owns the full list and all filtering.
  const bound = new Map<string, { localId: string; agentId: string }>();
  const resolve = visibleDshSession(store, bootstrap, canView, allows);
  const bind = (localId: string) => {
    const session = resolve(localId);
    if (!session) return '';
    bound.set(session.id, { localId, agentId: session.agentId });
    return session.id;
  };
  const canOpen = (id: string) => {
    const binding = bound.get(id);
    if (!binding) return false;
    const session = resolve(binding.localId);
    return session?.id === id && session.agentId === binding.agentId;
  };
  const catalog: PreviewCatalog = {
    language, dark, nativeInput, collapsed: left === 0, mac: process.platform === 'darwin',
    ...(panel && { panel }),
    unifiedRightbar: !panel && isUnifiedRightSidebarEnabled(),
    transcriptView: resolveTranscriptView(transcriptView),
  };
  if (palette) {
    catalog.palette = {};
    for (const key of WorkbenchColors) {
      const color = palette[key];
      if (typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color)) catalog.palette[key] = color;
    }
  }
  if (shortcuts) catalog.shortcuts = shortcuts.map(({ action, key, ctrl, meta, shift, alt, commandOrControl }) =>
    ({ action, key, ctrl, meta, shift, alt, commandOrControl }));
  const boundSessionIds = () => Array.from(bound.keys()).filter(canOpen);
  return { catalog, canOpen, bind, boundSessionIds, initialSessionId: currentSessionId ? bind(currentSessionId) : '' };
}
