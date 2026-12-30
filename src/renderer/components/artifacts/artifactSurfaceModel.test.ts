import { ArtifactContentView, ArtifactSpecialTab } from '@shared/artifactPreview/tabs';
import { TrustedRightSidebarKind } from '@shared/dshEngine/rightSidebarSlots';
import { describe, expect, test, vi } from 'vitest';

import { resolveSurfaceKind, sameSurfaceTab, type SurfaceCallback, surfaceProps, tabKinds } from './artifactSurfaceModel';

describe('unified artifact projection', () => {
  test('routes all special tabs and prioritizes a selected document over the previous special tab', () => {
    for (const special of Object.values(ArtifactSpecialTab)) {
      expect(resolveSurfaceKind(special)).toBe(tabKinds[special]);
    }
    const preview = { id: 'preview', artifactId: 'file', contentView: ArtifactContentView.Preview, openedAt: 0 };
    for (const [file, expected] of [
      ['file.DOCX', TrustedRightSidebarKind.Word],
      ['file.xlsx', TrustedRightSidebarKind.Office],
      ['file.pptx', TrustedRightSidebarKind.Office],
      ['file.md', TrustedRightSidebarKind.Artifact],
      ['file.html', TrustedRightSidebarKind.Artifact],
    ]) expect(resolveSurfaceKind(ArtifactSpecialTab.Browser, preview, file)).toBe(expected);
  });

  test('serializes own data and named callbacks only and replaces stale closures', () => {
    const handlers = new Map<string, SurfaceCallback>();
    const inherited = { onHidden: vi.fn() };
    const input = Object.assign(Object.create(inherited), {
      name: 'project', onOpen: vi.fn(), create: vi.fn(), hidden: vi.fn(), onUnset: undefined,
    });
    const model = surfaceProps(input, handlers);
    expect(structuredClone(model)).toEqual({ callbacks: ['onOpen', 'create'], values: { name: 'project' } });
    expect(handlers.get('onOpen')).toBe(input.onOpen);
    surfaceProps({}, handlers);
    expect(handlers.size).toBe(0);
  });

  test('skips transcript-only renders while publishing updated content and permissions', () => {
    const tab = {
      id: 'files', kind: TrustedRightSidebarKind.Files, title: 'Files',
      body: { values: { items: ['one'] }, callbacks: ['onOpen'] },
    };
    const next = structuredClone(tab);
    expect(sameSurfaceTab(tab, next)).toBe(true);
    next.body.callbacks.length = 0;
    expect(sameSurfaceTab(tab, next)).toBe(false);
    next.body.callbacks.push('onOpen');
    next.body.values.items.push('two');
    expect(sameSurfaceTab(tab, next)).toBe(false);
  });
});
