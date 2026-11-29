import { describe, expect, test } from 'vitest';

import { extractHtmlDocumentTitle } from './htmlDocumentTitle';

describe('extractHtmlDocumentTitle', () => {
  test('extracts and normalizes HTML title text with entities and whitespace', () => {
    const html = `
      <!doctype html>
      <html lang="zh-CN">
        <head>
          <meta charset="utf-8" />
          <title>
            歸藏设计 &middot; 作品集 &amp; 演示
          </title>
        </head>
      </html>
    `;

    expect(extractHtmlDocumentTitle(html, 'index.html')).toBe('歸藏设计 · 作品集 & 演示');
  });

  test('decodes numeric and named HTML entities in a single pass without double unescaping', () => {
    const html = '<title>AI &#8212; Q4 &quot;Launch&quot; &#x1F680; &amp;lt;tag&amp;gt;</title>';
    expect(extractHtmlDocumentTitle(html)).toBe('AI — Q4 "Launch" 🚀 &lt;tag&gt;');
  });

  test('strips nested and unclosed HTML tags safely', () => {
    const html = '<title><span>Report</span> <<script>alert(1)</script> Summary</title>';
    expect(extractHtmlDocumentTitle(html)).toBe('Report alert(1) Summary');
  });

  test.each([
    '<title>Document</title>',
    '<title>Untitled Document</title>',
    '<title>index.html</title>',
    '<title>   </title>',
    '<html><body><h1>No title tag</h1></body></html>',
  ])('returns null for missing or placeholder title %s', html => {
    expect(extractHtmlDocumentTitle(html, 'index.html')).toBeNull();
  });
});
