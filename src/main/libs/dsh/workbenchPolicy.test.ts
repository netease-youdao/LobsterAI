import { describe, expect, test } from 'vitest';

import { BETTER_SIDEBAR_FILES, BETTER_SIDEBAR_PREFIX } from '../../../shared/dshEngine/sessionExtensions';
import {
  sanitizeRuntimeSessionCatalog,
  validWorkbenchRequest,
  workbenchCommands,
  workbenchExternalUrl,
  workbenchOriginMatches,
  workbenchTabs,
} from './workbenchPolicy';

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

  test('accepts package-qualified pane ids only in the sidebar', () => {
    const file = { id: BETTER_SIDEBAR_FILES, title: 'Files', kind: 'files' };
    const request = { viewId: '08f2f576-b40c-41d6-b927-7275a7a100f2', coworkSessionId: 'a', top: 48 };
    const other = ['dsh-other:file', '@someone/tools:tab_2'].map(id => ({ id, kind: id, title: 'Other' }));
    const invalid = ['https:foo', 'javascript:alert', 'dsh-:file', ...['', '..', '/file', 'a:b', '../dir', 'x'.repeat(160)]
      .map(name => BETTER_SIDEBAR_PREFIX + name)];
    const tabs = [file, ...other, ...invalid.map(id => ({ ...file, id }))];
    const result = sanitizeRuntimeSessionCatalog({ views: tabs, tabs, hasTabsInfo: true });
    expect(result?.views).toEqual([]);
    expect(result?.tabs).toEqual([file, ...other]);
    expect(workbenchTabs(tabs)).toEqual([file, ...other].map(({ id, title }) => ({ id, title })));
    for (const { id } of other) expect(validWorkbenchRequest({ ...request, tabId: id })).toBe(true);
    expect(validWorkbenchRequest({ ...request, tabId: file.id })).toBe(true);
    expect(validWorkbenchRequest({ ...request, coworkSessionId: file.id })).toBe(false);
    for (const tabId of invalid) expect(validWorkbenchRequest({ ...request, tabId })).toBe(false);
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

  test('allows only safe external http, https and mailto URLs outside the Host origin', () => {
    const origin = 'http://127.0.0.1:8111';
    expect(workbenchExternalUrl('https://code.claude.com/docs/en/claude-projects.md', origin))
      .toBe('https://code.claude.com/docs/en/claude-projects.md');
    expect(workbenchExternalUrl('http://localhost:3000/demo?a=1#top', origin))
      .toBe('http://localhost:3000/demo?a=1#top');
    expect(workbenchExternalUrl('mailto:hello@example.com?subject=Hi', origin))
      .toBe('mailto:hello@example.com?subject=Hi');
    for (const denied of [
      origin + '/session/1',
      'https://user:pass@example.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'vbscript:msgbox(1)',
      'smb://host/share',
      'about:blank',
      'mailto:',
      '',
      'not-a-url',
      null,
      undefined,
    ]) {
      expect(workbenchExternalUrl(denied, origin)).toBeNull();
    }
  });
});
