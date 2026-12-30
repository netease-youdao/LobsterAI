import { describe, expect, test } from 'vitest';

import { WorkbenchOffice } from './workbench';
import { workbenchDocumentLinks, workbenchDocumentPath } from './workbenchDocuments';

describe('workbench deliverable links', () => {
  test('matches stored and browser-encoded links, including spaces and non-ASCII filenames', () => {
    const target = 'file:///work/Obsidian%20Vault/老人与海.pptx';
    const file = '/work/Obsidian Vault/老人与海.pptx';
    expect(workbenchDocumentPath(new URL(target).href)).toBe(file);
    expect(workbenchDocumentLinks('[幻灯片](' + target + ')\n[第二个入口](' + new URL(target).href + ')'))
      .toEqual([{ path: file, name: '老人与海.pptx', format: WorkbenchOffice.Slides }]);
    expect(workbenchDocumentPath('file://localhost/C:/work/Test%20report.DOCX')).toBe('C:/work/Test report.DOCX');
    expect(workbenchDocumentPath('file:///work/100%2520%23.xlsx')).toBe('/work/100%20#.xlsx');
  });

  test('keeps distinct paths and filters out examples, hidden content and web links', () => {
    const reply = [
      '[first](reports/a.xlsx) [second](other/a.xlsx) [third](notes.docx)',
      '[web](https://example.com/deck.pptx) [other](notes.md) ![image](fake.pptx)',
      '`[example](example.docx)`',
      '<think>[private](hidden.pptx)</think>',
      '~~~', '[example](sample.pptx)', '~~~',
    ].join('\n');
    expect(workbenchDocumentLinks(reply)).toEqual([
      { path: 'reports/a.xlsx', name: 'a.xlsx', format: WorkbenchOffice.Sheet },
      { path: 'other/a.xlsx', name: 'a.xlsx', format: WorkbenchOffice.Sheet },
      { path: 'notes.docx', name: 'notes.docx', format: WorkbenchOffice.Word },
      { path: 'notes.md', name: 'notes.md', format: 'md' },
    ]);
    expect(workbenchDocumentLinks(null)).toEqual([]);
  });

  test('lists mixed media in reply order and keeps distinct paths with identical basenames', () => {
    const paths = ['dist/index.html', 'film/preview.mp4', 'film/poster.jpg', 'shots/ui.png', 'shots/mobile/ui.png', 'README.md'];
    const reply = paths.map(file => '[查看](file:///My%20Files/' + file + ')').join(' · ');
    expect(workbenchDocumentLinks(reply + ' [code](helper.js) [remote](https://example.org/page.html) [secret](.env.local)'))
      .toEqual(paths.map(file => ({
        path: '/My Files/' + file, name: file.split('/').pop(), format: file.split('.').pop(),
      })));
  });

  test('rejects ambiguous, malformed and non-local destinations', () => {
    for (const value of [
      'file://server/share/a.pptx', 'file:////server/a.xlsx', 'file:relative.docx',
      'file:///a/%2e%2e/b.pptx', 'file:///a%5Cb.pptx', 'file:///a%2Fb.pptx',
      'file:///a%00.docx', 'file:///a%ff.xlsx', '//server/a.docx', '../x.docx',
      'file:///a.md?next=b.docx', 'file:///a.md#b.pptx', 'https://example.com/a.docx',
    ]) expect(workbenchDocumentPath(value), value).toBeNull();
  });
});
