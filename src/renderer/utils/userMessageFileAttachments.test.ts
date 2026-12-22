import { describe, expect, test } from 'vitest';

import { extractRemoteMessageFileAttachments, extractUserMessageFileAttachments, getUserMessageDisplayParts, type UserMessageFileAttachment } from './userMessageFileAttachments';

// ─── Passthrough ────────────────────────────────────────────

describe('passthrough (no attachment lines)', () => {
  test('empty string', () => {
    const result = extractUserMessageFileAttachments('');
    expect(result.text).toBe('');
    expect(result.attachments).toEqual([]);
  });

  test('plain text unchanged', () => {
    const result = extractUserMessageFileAttachments('帮我总结这份文档');
    expect(result.text).toBe('帮我总结这份文档');
    expect(result.attachments).toEqual([]);
  });

  test('label with relative path is not extracted', () => {
    const content = '输入文件: docs/readme.md';
    const result = extractUserMessageFileAttachments(content);
    expect(result.text).toBe(content);
    expect(result.attachments).toEqual([]);
  });

  test('label mentioned mid-sentence is not extracted', () => {
    const content = '请注意输入文件: /tmp/a.txt 的编码问题';
    const result = extractUserMessageFileAttachments(content);
    // The trailing prose keeps this line matching as one long "path"; a path
    // like that fails the reveal stat-check gracefully. But a mid-line label
    // preceded by text must never match.
    expect(result.attachments).toEqual([]);
    expect(result.text).toBe(content);
  });

  test('markdown content unchanged', () => {
    const md = '## 计划\n\n- 第一步\n- 第二步';
    const result = extractUserMessageFileAttachments(md);
    expect(result.text).toBe(md);
    expect(result.attachments).toEqual([]);
  });
});

// ─── Extraction ─────────────────────────────────────────────

describe('file attachment extraction', () => {
  test('zh file line appended after prompt', () => {
    const result = extractUserMessageFileAttachments(
      '看看这个日志有什么问题\n\n输入文件: /Users/me/logs/lobsterai-logs-20260810.txt',
    );
    expect(result.text).toBe('看看这个日志有什么问题');
    expect(result.attachments).toEqual([
      {
        path: '/Users/me/logs/lobsterai-logs-20260810.txt',
        name: 'lobsterai-logs-20260810.txt',
        isDirectory: false,
      },
    ]);
  });

  test('en labels', () => {
    const result = extractUserMessageFileAttachments(
      'Summarize these\n\nInput Files: /Users/me/report.pdf\nInput Folder: /Users/me/project',
    );
    expect(result.text).toBe('Summarize these');
    expect(result.attachments).toEqual([
      { path: '/Users/me/report.pdf', name: 'report.pdf', isDirectory: false },
      { path: '/Users/me/project', name: 'project', isDirectory: true },
    ]);
  });

  test('zh folder label wins over its file-label prefix', () => {
    const result = extractUserMessageFileAttachments('输入文件夹: /Users/me/project');
    expect(result.text).toBe('');
    expect(result.attachments).toEqual([
      { path: '/Users/me/project', name: 'project', isDirectory: true },
    ]);
  });

  test('attachment-only message leaves empty text', () => {
    const result = extractUserMessageFileAttachments('输入文件: /tmp/a.csv\n输入文件: /tmp/b.csv');
    expect(result.text).toBe('');
    expect(result.attachments.map(a => a.name)).toEqual(['a.csv', 'b.csv']);
  });

  test('windows drive and UNC paths', () => {
    const result = extractUserMessageFileAttachments(
      String.raw`输入文件: C:\Users\me\数据 报表.xlsx` + '\n' + String.raw`输入文件: \\server\share\a.docx`,
    );
    expect(result.attachments).toEqual([
      { path: String.raw`C:\Users\me\数据 报表.xlsx`, name: '数据 报表.xlsx', isDirectory: false },
      { path: String.raw`\\server\share\a.docx`, name: 'a.docx', isDirectory: false },
    ]);
  });

  test('path with spaces is kept intact', () => {
    const result = extractUserMessageFileAttachments('输入文件: /Users/me/My Documents/final report.pdf');
    expect(result.attachments).toEqual([
      { path: '/Users/me/My Documents/final report.pdf', name: 'final report.pdf', isDirectory: false },
    ]);
  });

  test('Windows paths are deduped case-insensitively while POSIX paths preserve case', () => {
    const result = extractUserMessageFileAttachments(
      String.raw`输入文件: C:\tmp\a.txt` + '\n'
        + String.raw`Input Files: c:\TMP\A.TXT` + '\n'
        + '输入文件: /tmp/a.txt\nInput Files: /TMP/A.TXT',
    );
    expect(result.attachments.map(attachment => attachment.path)).toEqual([
      String.raw`C:\tmp\a.txt`,
      '/tmp/a.txt',
      '/TMP/A.TXT',
    ]);
  });

  test('only strips the trailing generated block', () => {
    const result = extractUserMessageFileAttachments(
      '第一段\n\n第二段\n\n输入文件: /tmp/a.txt',
    );
    expect(result.text).toBe('第一段\n\n第二段');
    expect(result.attachments).toHaveLength(1);
  });

  test('attachment-looking lines in the body or a quote are preserved', () => {
    const content = '输入文件: /tmp/a.txt\n\n> 输入文件: /tmp/quoted.txt\n\n用中文回答';
    const result = extractUserMessageFileAttachments(content);
    expect(result.text).toBe(content);
    expect(result.attachments).toEqual([]);
  });
});

describe('mobile file attachment display', () => {
  const folder = `remote-inputs/${'a'.repeat(64)}/344bf80f-a6a1-4a77-b875-6f484f1a50a6`;
  const id = 'f04a415a-5f64-4636-bc16-2702260faab9';
  const video = { name: '485.mp4', path: `C:/Users/me/${folder}/${id}.mp4`.replace(/\//gu, '\\'), isDirectory: false };
  const document = { name: '报告 ] "终稿".pdf', path: `/Users/me/Application Support/${folder}/${id}.pdf`, isDirectory: false };
  const reference = (file: UserMessageFileAttachment) => `[File: ${JSON.stringify(file.name)}] ${JSON.stringify(file.path)}`;

  test('keeps a verbatim mobile reference in a desktop message', () => {
    const content = reference(video);
    expect(getUserMessageDisplayParts(content, { remoteRunId: 'local-run' })).toEqual({
      text: content, attachments: [], pastedTexts: [],
    });
  });

  test.each([{ remoteCommandId: 'command' }, { isForkedRemoteUserMessage: true }])(
    'keeps quoted desktop labels in the caption of a mobile file', metadata => {
      const caption = '输入文件: /tmp/example.txt';
      expect(getUserMessageDisplayParts(caption + '\n\n' + reference(video), metadata)).toEqual({
        text: caption, attachments: [video], pastedTexts: [],
      });
    },
  );

  test('shows the original filename for an attachment-only Windows message', () => {
    expect(extractRemoteMessageFileAttachments(reference(video))).toEqual({ text: '', attachments: [video] });
  });

  test('keeps the caption, image fallback and file order across platforms', () => {
    const fallback = '[File: "大图.jpg"]';
    const content = ['总结一下', reference(document), fallback, reference(video)].join('\n\n');
    expect(extractRemoteMessageFileAttachments(content)).toEqual({
      text: `总结一下\n\n${fallback}`, attachments: [document, video],
    });
  });

  test.each([
    reference(document) + '\n\n这是一个示例',
    '[File: "example.pdf"] "/tmp/example.pdf"',
    '[File: "broken.pdf"] "C:\\invalid"',
    '[File: "large.png"]',
  ])('preserves ordinary text, malformed references and standalone image fallbacks', content => {
    expect(extractRemoteMessageFileAttachments(content)).toEqual({ text: content, attachments: [] });
  });
});

describe('mixed image and file display parts', () => {
  test('renders both local image previews and multiple file cards in the same message', () => {
    const content = [
      '结合这张图和两份文件一起总结',
      '输入文件: /Users/me/attachments/report.pdf',
      '输入文件: /Users/me/attachments/notes.docx',
    ].join('\n');
    const result = getUserMessageDisplayParts(content, {
      localMediaAttachments: [
        { localPath: '/Users/me/attachments/report.pdf', mimeType: 'application/pdf', name: 'report.pdf' },
        { localPath: '/Users/me/attachments/notes.docx', mimeType: 'application/octet-stream', name: 'notes.docx' },
        { localPath: '/Users/me/attachments/popo-image-1.webp', mimeType: 'image/webp', name: 'popo-image-1.webp' },
      ],
    });
    expect(result).toEqual({
      text: '结合这张图和两份文件一起总结\n\n![](file:///Users/me/attachments/popo-image-1.webp)',
      attachments: [
        { path: '/Users/me/attachments/report.pdf', name: 'report.pdf', isDirectory: false },
        { path: '/Users/me/attachments/notes.docx', name: 'notes.docx', isDirectory: false },
      ],
      pastedTexts: [],
    });
  });

  test('renders both image preview and file card when message has no caption text', () => {
    const result = getUserMessageDisplayParts('输入文件: /Users/me/attachments/report.pdf', {
      localMediaAttachments: [
        { localPath: '/Users/me/attachments/report.pdf', mimeType: 'application/pdf', name: 'report.pdf' },
        { localPath: '/Users/me/attachments/popo-image-1.png', mimeType: 'image/png', name: 'popo-image-1.png' },
      ],
    });
    expect(result).toEqual({
      text: '![](file:///Users/me/attachments/popo-image-1.png)',
      attachments: [
        { path: '/Users/me/attachments/report.pdf', name: 'report.pdf', isDirectory: false },
      ],
      pastedTexts: [],
    });
  });
});
