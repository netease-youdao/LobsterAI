import { describe, expect, test } from 'vitest';

import { PluginPanelSource } from '../../../shared/dshEngine/pluginPanel';
import { TranscriptView } from '../../../shared/dshEngine/transcriptView';
import type { CoworkStore } from '../../coworkStore';
import type { DshBootstrap } from './dshBootstrap';
import { buildPreviewCatalog, validPreviewRequest } from './previewCatalog';

const request = {
  viewId: '8b873570-427f-4f02-8dc7-123456789abc', top: 0, left: 260, bottom: 128, nativeInput: false, language: 'zh', dark: false, currentSessionId: 'first',
};

test('panel navigation is session-bound and never accepts content, paths or an editor lease', () => {
  const panel = { source: PluginPanelSource.View, callId: 'call', seq: 9 };
  expect(validPreviewRequest({ ...request, panel })).toBe(true);
  for (const malformed of [null, {}, { source: 'unknown' }, { ...panel, callId: '' }, { ...panel, seq: -1 },
    { ...panel, path: '/private' }, { ...panel, token: 'auth' }, { ...panel, source: PluginPanelSource.Game }]) {
    expect(validPreviewRequest({ ...request, panel: malformed })).toBe(false);
  }
  expect(validPreviewRequest({ ...request, panel, currentSessionId: undefined })).toBe(false);
  expect(validPreviewRequest({ ...request, panel, staged: true })).toBe(false);
  expect(validPreviewRequest({ ...request, panel, nativeInput: true })).toBe(false);
});

function fixture(transcriptView?: TranscriptView) {
  const state = { allowed: true, excluded: false, forward: true, reverse: true, agent: 'research', enabled: true };
  const store = {
    remoteCreationOwner: () => null,
    getVisibleSidebarSession: (id: string) => id === 'hidden' ? null : ({
      id, title: id, agentId: id === 'disabled' ? id : state.agent, readOnlyHistory: id === 'legacy', cwd: '/private',
    }),
    getVisibleAgent: (id: string) => ({ enabled: state.enabled && id !== 'disabled' }),
  } as unknown as CoworkStore;
  const bootstrap = {
    localDshBindingStore: {
      getByCoworkSessionId: (id: string) => state.forward && id !== 'unbound' ? { dshSessionId: 'native-' + id } : null,
      getByDshSessionId: (id: string) => state.reverse ? { coworkSessionId: id.slice(7) } : null,
      isExcludedSession: (id: string) => state.excluded || id === 'native-excluded',
    },
    runtimeAdapter: {
      isInternalDshSession: (id: string) => id === 'native-internal',
      resolveExistingDshSessionId: (id: string) => id === 'moved' ? null : 'native-' + id,
    },
  } as unknown as DshBootstrap;
  const snapshot = buildPreviewCatalog(store, bootstrap, id => state.allowed && id !== 'private', { ...request, transcriptView });
  return { state, ...snapshot };
}

describe('preview agent catalog', () => {
  test('checks host metadata before creating a page', () => {
    expect(validPreviewRequest(request)).toBe(true);
    for (const transcriptView of Object.values(TranscriptView)) {
      expect(validPreviewRequest({ ...request, transcriptView })).toBe(true);
      expect(fixture(transcriptView).catalog.transcriptView).toBe(transcriptView);
    }
    expect(validPreviewRequest({ ...request, transcriptView: 'unknown' })).toBe(false);
    expect(validPreviewRequest({ ...request, staged: true })).toBe(true);
    expect(validPreviewRequest({ ...request, staged: true, nativeInput: true })).toBe(false);
    expect(validPreviewRequest({ ...request, staged: true, currentSessionId: undefined })).toBe(false);
    expect(validPreviewRequest({ ...request, staged: 1 })).toBe(false);
    for (const patch of [{ bottom: -1 }, { bottom: NaN }, { right: -1 }, { right: Infinity }, { nativeInput: 'yes' },
      { currentSessionId: undefined }, { left: -1 }, { left: 1025 }, { left: NaN }, { top: -1 }, { top: Infinity }, { viewId: 'x' }, { language: 'remote' },
      { currentSessionId: 4 }, { dark: 'false' }]) {
      expect(validPreviewRequest({ ...request, ...patch })).toBe(false);
    }
  });

  test('keeps sidebar data in LobsterAI and only grants access to the selected task and adopted drafts', () => {
    const { catalog, initialSessionId, canOpen, bind, boundSessionIds, state } = fixture();
    expect(catalog).toEqual({
      language: 'zh', transcriptView: TranscriptView.Standard, dark: false,
      nativeInput: false, collapsed: false, mac: process.platform === 'darwin', unifiedRightbar: true,
    });
    expect(initialSessionId).toBe('native-first');
    expect(canOpen('native-first')).toBe(true);
    expect(canOpen('native-new')).toBe(false);
    expect(boundSessionIds()).toEqual(['native-first']);
    expect(bind('new')).toBe('native-new');
    expect(canOpen('native-new')).toBe(true);
    expect(boundSessionIds()).toEqual(['native-first', 'native-new']);
    state.allowed = false;
    expect(boundSessionIds()).toEqual([]);
    state.allowed = true;
    for (const id of ['private', 'excluded', 'internal', 'legacy', 'moved', 'unbound', 'disabled', 'hidden']) {
      expect(bind(id)).toBe('');
      expect(canOpen('native-' + id)).toBe(false);
    }
  });

  test('rechecks visibility, ownership and both bindings when clicking a stale row', () => {
    for (const change of [{ allowed: false }, { excluded: true }, { forward: false }, { reverse: false },
      { agent: 'main' }, { enabled: false }]) {
      const { state, canOpen } = fixture();
      Object.assign(state, change);
      expect(canOpen('native-first')).toBe(false);
    }
  });
});
