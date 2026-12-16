// @vitest-environment happy-dom
import { configureStore } from '@reduxjs/toolkit';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { makeSlidesFixture } from '../../../../tests/fixtures/slides';
import { TemplateAction, type TemplateRequest, TemplateScope } from '../../../shared/pptCreation/library';
import PptLibraryTemplateThumb from './PptLibraryTemplateThumb';
import { resetTemplateCoverCacheForTest } from './templateCoverCache';
import { TemplateCoverSize, TemplateThumbState } from './templateCoverModel';

vi.mock('../../services/office/slides/slidesXml', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/office/slides/slidesXml')>();
  const { nodeXmlCodec } = await import('../../../../tests/fixtures/slides');
  return { ...actual, browserXmlCodec: nodeXmlCodec };
});

const revisionA = {
  scope: TemplateScope.Personal,
  id: '1'.repeat(64),
  name: '水循环草稿',
  version: 1,
  digest: 'a'.repeat(64),
  pages: 8,
  active: true,
};

let validDeckBase64 = '';
const roots: Root[] = [];

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
    });
  }
}

beforeAll(async () => {
  await import('./TemplateSlideCover');
  validDeckBase64 = Buffer.from(await makeSlidesFixture()).toString('base64');
});

beforeEach(() => {
  resetTemplateCoverCacheForTest();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', undefined);
});

afterEach(() => {
  while (roots.length > 0) {
    const r = roots.pop();
    act(() => r?.unmount());
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  delete (window as { electron?: unknown }).electron;
});

function mountWith(node: React.ReactElement, ownerAccountKey = 'user-1', accountGeneration = 1) {
  const store = configureStore({
    reducer: (state = { auth: { ownerAccountKey, accountGeneration } }) => state,
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(createElement(Provider, { store, children: node } as React.ComponentProps<typeof Provider>));
  });
  return { container, root };
}

describe('PptLibraryTemplateThumb', () => {
  test('shows neutral loading without flashing fallback art, transitions to real slide, and renders instant on cache hit', async () => {
    let resolveRead!: (value: {
      revisions: typeof revisionA[];
      team: boolean;
      canPublish: boolean;
      file: { name: string; mimeType: string; base64Data: string };
    }) => void;
    const library = vi.fn((req: TemplateRequest) => {
      expect(req.action).toBe(TemplateAction.Read);
      return new Promise(resolve => {
        resolveRead = resolve;
      });
    });
    Object.defineProperty(window, 'electron', { value: { pptCreation: { library } }, configurable: true });

    const { container: cardContainer } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card }),
    );
    await flush(3);

    // While loading, show the neutral shimmer surface and never flash the illustrated fallback.
    expect(library).toHaveBeenCalledTimes(1);
    expect(cardContainer.querySelector('[data-ppt-cover-loading]')).toBeTruthy();
    expect(cardContainer.querySelector('[data-ppt-cover-art]')).toBeNull();
    expect(cardContainer.querySelector(`[data-ppt-cover-state="${TemplateThumbState.Loading}"]`)).toBeTruthy();

    // A cacheOnly pill mounted while the read is in flight stays in loading and avoids flashing too.
    const { container: pillContainer } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Pill, cacheOnly: true }),
    );
    expect(library).toHaveBeenCalledTimes(1);
    expect(pillContainer.querySelector('[data-ppt-cover-loading]')).toBeTruthy();
    expect(pillContainer.querySelector('[data-ppt-cover-art]')).toBeNull();

    resolveRead({
      revisions: [revisionA],
      team: false,
      canPublish: false,
      file: { name: 'deck.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', base64Data: validDeckBase64 },
    });
    await flush();

    expect(cardContainer.querySelector('.lobster-slide')).toBeTruthy();
    expect(cardContainer.querySelector(`[data-ppt-cover-state="${TemplateThumbState.Ready}"]`)).toBeTruthy();
    expect(cardContainer.querySelector('[data-ppt-cover-art]')).toBeNull();
    expect(cardContainer.textContent).toContain('季度汇报');
    expect(pillContainer.querySelector('.lobster-slide')).toBeTruthy();
    expect(pillContainer.querySelector(`[data-ppt-cover-state="${TemplateThumbState.Ready}"]`)).toBeTruthy();

    // Re-mounting after cache population renders immediately with no fade/loading shimmer.
    const { container: remounted } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card }),
    );
    await flush(2);
    expect(library).toHaveBeenCalledTimes(1);
    expect(remounted.querySelector('.lobster-slide')).toBeTruthy();
    expect(remounted.querySelector('[data-ppt-cover-instant="true"]')).toBeTruthy();
    expect(remounted.querySelector('[data-ppt-cover-loading]')).toBeNull();
  });

  test('shows fallback immediately for idle cacheOnly and recovers from parse or IPC failures without staying stuck loading', async () => {
    const library = vi.fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({
        revisions: [revisionA],
        team: false,
        canPublish: false,
        file: { name: 'broken.pptx', mimeType: 'application/octet-stream', base64Data: 'not-valid-zip' },
      });
    Object.defineProperty(window, 'electron', { value: { pptCreation: { library } }, configurable: true });

    const { container: idleCompact } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Compact, cacheOnly: true }),
    );
    expect(library).not.toHaveBeenCalled();
    expect(idleCompact.querySelector('[data-ppt-cover-art="compact"]')).toBeTruthy();
    expect(idleCompact.querySelector('[data-ppt-cover-loading]')).toBeNull();

    // Transient IPC rejection falls back instead of hanging on loading, and is not cached as empty.
    const { container: failedOnce, root: failedRoot } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card }),
    );
    await flush();
    expect(library).toHaveBeenCalledTimes(1);
    expect(failedOnce.querySelector('[data-ppt-cover-art="card"]')).toBeTruthy();
    expect(failedOnce.querySelector('[data-ppt-cover-loading]')).toBeNull();
    act(() => failedRoot.unmount());

    // Subsequent mount retries; unparseable zip also settles on fallback and caches empty.
    const { container: broken } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card }),
    );
    await flush();
    expect(library).toHaveBeenCalledTimes(2);
    expect(broken.querySelector('[data-ppt-cover-art="card"]')).toBeTruthy();
    expect(broken.querySelector('[data-ppt-cover-loading]')).toBeNull();
  });

  test('drops cached covers when the active account changes', async () => {
    const library = vi.fn(async () => ({
      revisions: [revisionA],
      team: false,
      canPublish: false,
      file: { name: 'deck.pptx', mimeType: 'application/octet-stream', base64Data: validDeckBase64 },
    }));
    Object.defineProperty(window, 'electron', { value: { pptCreation: { library } }, configurable: true });

    mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card }),
      'user-1',
      1,
    );
    await flush();
    expect(library).toHaveBeenCalledTimes(1);

    const { container: otherUserContainer } = mountWith(
      createElement(PptLibraryTemplateThumb, { revision: revisionA, project: '/proj', size: TemplateCoverSize.Card, cacheOnly: true }),
      'user-2',
      2,
    );
    await flush(2);
    expect(library).toHaveBeenCalledTimes(1);
    expect(otherUserContainer.querySelector('.lobster-slide')).toBeNull();
    expect(otherUserContainer.querySelector('[data-ppt-cover-art="card"]')).toBeTruthy();
  });
});
