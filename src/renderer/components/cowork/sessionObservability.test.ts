import { describe, expect, test } from 'vitest';

import { CoworkSystemMessageKind } from '../../../common/coworkSystemMessages';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { CoworkMessage } from '../../types/cowork';
import {
  buildDshSessionViewHash,
  buildDshSessionViewTargetKey,
  buildDshSessionViewUrl,
  CoworkSessionViewMode,
  extractDshSessionId,
  resolveEffectiveSessionViewMode,
  resolveObservabilitySessionId,
} from './sessionObservability';

describe('sessionObservability', () => {
  test('extractDshSessionId strips the dsh: prefix and accepts native session- IDs', () => {
    expect(extractDshSessionId(`${DSH_SESSION_ID_PREFIX}abc-123`)).toBe('abc-123');
    expect(extractDshSessionId(`  ${DSH_SESSION_ID_PREFIX}session-xyz  `)).toBe('session-xyz');
    expect(extractDshSessionId('session-native-42')).toBe('session-native-42');
  });

  test('extractDshSessionId returns null for empty or non-DSH session IDs', () => {
    expect(extractDshSessionId(null)).toBeNull();
    expect(extractDshSessionId(undefined)).toBeNull();
    expect(extractDshSessionId('')).toBeNull();
    expect(extractDshSessionId(DSH_SESSION_ID_PREFIX)).toBeNull();
    expect(extractDshSessionId('openclaw-legacy-id')).toBeNull();
  });

  const reply: CoworkMessage = {
    id: 'reply', type: 'assistant', content: 'ok', timestamp: 1,
    metadata: { dshSessionId: `${DSH_SESSION_ID_PREFIX}session-live`, seq: 5, isFinal: true },
  };

  test('uses a committed assistant event until the real session binding arrives', () => {
    const messages: CoworkMessage[] = [
      { ...reply, metadata: { dshSessionId: `${DSH_SESSION_ID_PREFIX}session-earlier`, seq: 3 } },
      reply,
      { ...reply, type: 'user', metadata: { dshSessionId: `${DSH_SESSION_ID_PREFIX}untrusted`, seq: 6 } },
    ];
    expect(resolveObservabilitySessionId({ claudeSessionId: null, messages })).toBe('session-live');
    expect(resolveObservabilitySessionId({ claudeSessionId: 'session-bound', messages })).toBe('session-bound');
    expect(resolveObservabilitySessionId({ claudeSessionId: 'legacy', messages })).toBeNull();
  });

  test('does not open stale or unverified sessions from a fork, reset, or incomplete event', () => {
    const session = { claudeSessionId: null, messages: [reply] };
    expect(resolveObservabilitySessionId({ ...session, parentSessionId: 'parent' })).toBeNull();
    expect(resolveObservabilitySessionId({ ...session, messages: [
      reply, { ...reply, type: 'system', metadata: { kind: CoworkSystemMessageKind.SessionReset } },
    ] })).toBeNull();
    expect(resolveObservabilitySessionId({ ...session, messages: [
      { ...reply, type: 'user' }, { ...reply, metadata: { ...reply.metadata, seq: undefined } },
    ] })).toBeNull();
  });

  test('resolveEffectiveSessionViewMode falls back to chat when developer mode or DSH session is absent', () => {
    expect(resolveEffectiveSessionViewMode({
      requestedMode: CoworkSessionViewMode.Trajectory,
      developerModeEnabled: false,
      dshSessionId: 'sess-1',
    })).toBe(CoworkSessionViewMode.Chat);

    expect(resolveEffectiveSessionViewMode({
      requestedMode: CoworkSessionViewMode.Stats,
      developerModeEnabled: true,
      dshSessionId: null,
    })).toBe(CoworkSessionViewMode.Chat);

    expect(resolveEffectiveSessionViewMode({
      requestedMode: CoworkSessionViewMode.Trajectory,
      developerModeEnabled: true,
      dshSessionId: 'sess-1',
    })).toBe(CoworkSessionViewMode.Trajectory);

    expect(resolveEffectiveSessionViewMode({
      requestedMode: CoworkSessionViewMode.Stats,
      developerModeEnabled: true,
      dshSessionId: 'sess-1',
    })).toBe(CoworkSessionViewMode.Stats);
  });

  test('buildDshSessionViewHash and buildDshSessionViewUrl construct session-view embed URLs', () => {
    const hash = buildDshSessionViewHash({
      sessionId: 'sess-42',
      view: CoworkSessionViewMode.Trajectory,
      theme: 'dark',
      language: 'zh',
    });
    const params = new URLSearchParams(hash);
    expect(params.get('lobster-embed')).toBe('1');
    expect(params.get('panelKind')).toBe('session-view');
    expect(params.get('sessionId')).toBe('sess-42');
    expect(params.get('view')).toBe('trajectory');
    expect(params.get('theme')).toBe('dark');
    expect(params.get('lang')).toBe('zh');

    const url = buildDshSessionViewUrl('http://127.0.0.1:4321/?token=secret#old', {
      sessionId: 'sess-42',
      view: CoworkSessionViewMode.Stats,
      theme: 'light',
      language: 'en',
    });
    const parsed = new URL(url);
    expect(parsed.origin).toBe('http://127.0.0.1:4321');
    expect(parsed.search).toBe('?token=secret');
    const urlHashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    expect(urlHashParams.get('panelKind')).toBe('session-view');
    expect(urlHashParams.get('sessionId')).toBe('sess-42');
    expect(urlHashParams.get('view')).toBe('stats');

    const customHash = buildDshSessionViewHash({
      sessionId: 'sess-42',
      view: 'CustomPluginView',
      theme: 'dark',
      language: 'zh',
    });
    expect(new URLSearchParams(customHash).get('view')).toBe('CustomPluginView');
    expect(buildDshSessionViewTargetKey('sess-42', 'CustomPluginView')).toBe('session-view:sess-42:CustomPluginView');
  });
});
