import { describe, expect, test } from 'vitest';

import {
  CodeFileIcon,
  getFileTypeInfo,
  HtmlFileIcon,
  ImageFileIcon,
  JavaScriptFileIcon,
  MarkdownFileIcon,
  PdfIcon,
  PythonFileIcon,
  TypeScriptFileIcon,
} from './index';

describe('file type icon mapping', () => {
  test.each(['page.html', 'legacy.htm', 'PAGE.HTML'])(
    'uses the web page globe document icon for HTML file %s',
    fileName => {
      const info = getFileTypeInfo(fileName);

      expect(info.icon).toBe(HtmlFileIcon);
      expect(info.color).toBe('#4176E6');
      expect(info.label).toBe('HTML');
    },
  );

  test.each(['notes.md', 'README.MD', 'guide.mdx', 'README'])(
    'uses the dedicated Markdown icon for %s',
    fileName => {
      const info = getFileTypeInfo(fileName);

      expect(info.icon).toBe(MarkdownFileIcon);
      expect(info.label).toBe('Markdown');
    },
  );

  test('maps JavaScript, TypeScript, Python, PDF, code, and image extensions to distinct icons', () => {
    expect(getFileTypeInfo('open-headed.mjs').icon).toBe(JavaScriptFileIcon);
    expect(getFileTypeInfo('index.ts').icon).toBe(TypeScriptFileIcon);
    expect(getFileTypeInfo('create_docx.py').icon).toBe(PythonFileIcon);
    expect(getFileTypeInfo('report.pdf')).toMatchObject({ icon: PdfIcon, label: 'PDF' });
    expect(getFileTypeInfo('first.png')).toMatchObject({ icon: ImageFileIcon, label: 'Image' });
    expect(getFileTypeInfo('Dockerfile').icon).toBe(CodeFileIcon);
  });
});
