// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD } from '../utils/markdownBlocks';
import MarkdownContent from './MarkdownContent';

vi.mock('./CodeBlock', () => ({
  default: ({ inline, children }: { inline?: boolean; children: React.ReactNode }) =>
    React.createElement(inline ? 'code' : 'pre', { 'data-code-preview': true }, children),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

describe('MarkdownContent mounted lifecycle', () => {
  test('never reverse-collapses or remounts frozen blocks when a long reply transitions from streaming to settled', async () => {
    const blocks = Array.from({ length: 126 }, (_, i) => (
      i % 4 === 0
        ? `### ${i / 4 + 1}. 心理效应`
        : `第 ${i + 1} 段正文内容，包含 **重点**。`
    ));
    const partialContent = blocks.slice(0, 60).join('\n\n');
    const finalContentWithTrailingNewline = `${blocks.join('\n\n')}\n`;
    const finalizedTrimmedContent = blocks.join('\n\n');

    await act(async () => {
      root.render(React.createElement(MarkdownContent, {
        content: partialContent,
        isStreaming: true,
      }));
    });

    const firstHeadingNode = container.querySelector('h3');
    expect(firstHeadingNode?.textContent).toBe('1. 心理效应');

    await act(async () => {
      root.render(React.createElement(MarkdownContent, {
        content: finalContentWithTrailingNewline,
        isStreaming: true,
      }));
    });

    expect(container.querySelector('h3')).toBe(firstHeadingNode);
    expect(container.textContent).toContain('第 126 段正文内容');

    await act(async () => {
      root.render(React.createElement(MarkdownContent, {
        content: finalizedTrimmedContent,
        isStreaming: false,
      }));
    });

    // Existing DOM node survives streaming -> settled without reparenting or collapsing.
    expect(container.querySelector('h3')).toBe(firstHeadingNode);
    expect(container.textContent).toContain('第 126 段正文内容');
    expect(container.querySelector('[data-markdown-deferred-tail]')).toBeNull();
    expect(container.textContent).not.toMatch(/已显示前|继续加载|展开全部|Load more|Show all/);
  });

  test('giant settled documents auto-hydrate seamlessly via IntersectionObserver without manual buttons', async () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const originalObserver = globalThis.IntersectionObserver;
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [0];
      private readonly cb: IntersectionObserverCallback;

      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        callbacks.push(cb);
      }

      observe(): void {
        // Controlled manually by the test below.
      }

      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }

      trigger(isIntersecting: boolean): void {
        this.cb(
          [{ isIntersecting } as IntersectionObserverEntry],
          this,
        );
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      cb(0);
      return 1;
    };
    window.cancelAnimationFrame = () => {};

    try {
      const sectionCount = 45;
      const giantDoc = Array.from({ length: sectionCount }, (_, i) => (
        `## Giant Section ${i + 1}\n\n${'x'.repeat(2400)}`
      )).join('\n\n');
      expect(giantDoc.length).toBeGreaterThan(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD);

      await act(async () => {
        root.render(React.createElement(MarkdownContent, { content: giantDoc }));
      });

      expect(container.querySelector('[data-markdown-deferred-tail="true"]')).not.toBeNull();
      expect(container.textContent).toContain('Giant Section 1');
      expect(container.textContent).not.toContain(`Giant Section ${sectionCount}`);
      expect(container.textContent).not.toMatch(/已显示前|继续加载|展开全部|Load more|Show all/);

      // Repeated intersection advances mounted chunks until the full document is present.
      for (let step = 0; step < 20; step += 1) {
        if (!container.querySelector('[data-markdown-deferred-tail="true"]')) break;
        const latestCallback = callbacks[callbacks.length - 1];
        await act(async () => {
          latestCallback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        });
      }

      expect(container.querySelector('[data-markdown-deferred-tail="true"]')).toBeNull();
      expect(container.textContent).toContain(`Giant Section ${sectionCount}`);
    } finally {
      globalThis.IntersectionObserver = originalObserver;
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancelRaf;
    }
  });
});
