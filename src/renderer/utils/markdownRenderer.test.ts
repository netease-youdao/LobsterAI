import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import { renderMarkdownToJsx } from './markdownRenderer';

const safeUrl = (url: string): string => (/^https?:/i.test(url.trim()) ? url.trim() : '');

describe('renderMarkdownToJsx', () => {
  test('renders plain prose and GFM via the fast no-math processor cleanly across repeated calls', () => {
    const first = renderToStaticMarkup(
      renderMarkdownToJsx('# 标题\n\n第一段包含 **加粗** 和 [链接](https://example.com)。', {
        components: {},
        urlTransform: safeUrl,
      }),
    );
    const second = renderToStaticMarkup(
      renderMarkdownToJsx('| A | B |\n|---|---|\n| 1 | 2 |', {
        components: {},
        urlTransform: safeUrl,
      }),
    );

    expect(first).toContain('<h1>标题</h1>');
    expect(first).toContain('<strong>加粗</strong>');
    expect(first).toContain('href="https://example.com"');
    expect(second).toContain('<table>');
  });

  test('renders inline math, fenced math blocks, and mhchem formulas while respecting deferMath', () => {
    const mathHtml = renderToStaticMarkup(
      renderMarkdownToJsx('能量 $E=mc^2$ 与化学式 $\\ce{H2O}$\n\n```math\nx + y = z\n```', {
        components: {},
        urlTransform: safeUrl,
      }),
    );
    expect(mathHtml).toContain('class="katex"');
    expect(mathHtml).toContain('class="katex-display"');

    const deferredHtml = renderToStaticMarkup(
      renderMarkdownToJsx('$$\n\\frac{a', {
        components: {},
        urlTransform: safeUrl,
        deferMath: true,
      }),
    );
    expect(deferredHtml).not.toContain('katex-error');
    expect(deferredHtml).toContain('\\frac{a');
  });

  test('strips raw HTML execution and unsafe URL protocols', () => {
    const html = renderToStaticMarkup(
      renderMarkdownToJsx('<script>alert(1)</script>\n\n[xss](javascript:alert(1))', {
        components: {},
        urlTransform: safeUrl,
      }),
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('href=""');
  });
});
