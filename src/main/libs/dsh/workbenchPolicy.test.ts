import { describe, expect, test } from 'vitest';

import { validWorkbenchRequest, workbenchCommands, workbenchOriginMatches, workbenchTabs } from './workbenchPolicy';

describe('workbench navigation boundary', () => {
  test('accepts a tab identity but never a URL, malformed lease or invalid bounds', () => {
    const valid = { viewId: '08f2f576-b40c-41d6-b927-7275a7a100f2', coworkSessionId: 'a', top: 48 };
    expect(validWorkbenchRequest(valid)).toBe(true);
    expect(validWorkbenchRequest({ ...valid, tabId: '@zseven-w/dsh-game-studio/shelf' })).toBe(true);
    for (const patch of [{ viewId: '' }, { top: NaN }, { top: -5 }, { coworkSessionId: '' },
      { tabId: 'https://example.org' }, { tabId: {} }]) {
      expect(validWorkbenchRequest({ ...valid, ...patch })).toBe(false);
    }
  });

  test('reduces untrusted tabs to bounded text and distinct active ids', () => {
    const item = { id: 'ctx', title: ' context\u202e ', url: 'file:///x', granted: true };
    expect(workbenchTabs([null, item, { ...item, title: 'other' }, { id: 'a', title: ' ' },
      { id: 'bad id', title: 'invalid' }])).toEqual([{ id: item.id, title: 'context' }]);
    expect(workbenchTabs(Array.from({ length: 40 }, (_, i) => ({ id: String(i), title: 'a' })))).toHaveLength(24);
    expect(workbenchTabs({})).toEqual([]);
  });

  test('only exposes safe slash command names without arguments and plugin text', () => {
    const item = { name: 'game-studio', description: 'untrusted' };
    expect(workbenchCommands([null, item, item, { name: 'other' }, { name: '/bad' }, { name: 'run now' },
      { name: 'trick\nrun' }, { name: 'bad\u202e' }])).toEqual(['/game-studio', '/other']);
    expect(workbenchCommands({})).toEqual([]);
  });

  test('requires the exact local Host and rejects credentialed and non-HTTP pages', () => {
    const origin = 'http://127.0.0.1:8111';
    expect(workbenchOriginMatches(origin + '/connect?test', origin)).toBe(true);
    for (const next of ['http://127.0.0.1:8112/', 'http://user@127.0.0.1:8111', 'data:,a', 'about:blank', '']) {
      expect(workbenchOriginMatches(next, origin)).toBe(false);
    }
    expect(workbenchOriginMatches('http://example.org/', 'http://example.org')).toBe(false);
  });
});
