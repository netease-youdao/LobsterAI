import { EditorState } from 'prosemirror-state';
import { describe, expect, test } from 'vitest';

import { parseMarkdownFragment, parseMarkdownToDoc, serializeDocToMarkdown } from './bridge';
import { MarkdownMark, MarkdownNode, markdownWysiwygSchema, MathDelimiter, TableAlign } from './schema';

describe('WYSIWYG Markdown bridge: surgical preservation', () => {
  test('preserves untouched frontmatter, tables, comments, footnotes, link defs, BOM, and CRLF', () => {
    const original = [
      '\uFEFF---',
      'title: 测试文档',
      'author: LobsterAI',
      '---',
      '',
      '# 标题一',
      '',
      '第一段需要修改。',
      '',
      '|   列A   |   列B   |',
      '| :----- | -----: |',
      '| 值1    | 值2    |',
      '',
      '<!-- untouched comment -->',
      '',
      '带引用的 [官网][home] 与脚注[^1]。',
      '',
      '[^1]: 脚注说明',
      '',
      '[home]: https://example.com "示例"',
      '',
    ].join('\r\n');

    const { doc, snapshot } = parseMarkdownToDoc(original);
    // Zero-change round-trip is byte-for-byte identical.
    expect(serializeDocToMarkdown(doc, snapshot)).toBe(original);

    // Edit only paragraph "第一段需要修改。" -> "第一段已修改。"
    const state = EditorState.create({ doc });
    let targetPos = -1;
    doc.descendants((node, pos) => {
      if (node.type.name === MarkdownNode.Paragraph && node.textContent === '第一段需要修改。') {
        targetPos = pos;
        return false;
      }
      return true;
    });
    expect(targetPos).toBeGreaterThan(0);

    const tr = state.tr.insertText('第一段已修改。', targetPos + 1, targetPos + 1 + '第一段需要修改。'.length);
    const updated = serializeDocToMarkdown(tr.doc, snapshot);

    expect(updated).toBe(original.replace('第一段需要修改。', '第一段已修改。'));
  });

  test('preserves multi-node details HTML blocks verbatim when another paragraph is edited', () => {
    const original = [
      '前文段落',
      '',
      '<details>',
      '<summary>点击展开</summary>',
      '',
      '里面的 **加粗** 内容。',
      '</details>',
      '',
      '后文段落',
      '',
    ].join('\n');

    const { doc, snapshot } = parseMarkdownToDoc(original);
    const htmlBlocks: string[] = [];
    doc.forEach(child => {
      if (child.type.name === MarkdownNode.HtmlBlock) htmlBlocks.push(String(child.attrs.raw));
    });
    expect(htmlBlocks).toHaveLength(1);
    expect(htmlBlocks[0]).toContain('<details>');
    expect(htmlBlocks[0]).toContain('</details>');

    const state = EditorState.create({ doc });
    const tr = state.tr.insertText('已改', 1, 5);
    const serialized = serializeDocToMarkdown(tr.doc, snapshot);
    expect(serialized).toBe(original.replace('前文段落', '已改'));
  });

  test('handles empty document and clearing a document back to empty', () => {
    const empty = parseMarkdownToDoc('');
    expect(serializeDocToMarkdown(empty.doc, empty.snapshot)).toBe('');

    const nonEmpty = parseMarkdownToDoc('# Hello\n');
    const clearedDoc = markdownWysiwygSchema.nodes[MarkdownNode.Doc].create(
      null,
      markdownWysiwygSchema.nodes[MarkdownNode.Paragraph].create(),
    );
    expect(serializeDocToMarkdown(clearedDoc, nonEmpty.snapshot)).toBe('');
  });
});

describe('WYSIWYG Markdown bridge: GFM tables (alignment, multiline <br>, escaped pipes)', () => {
  test('parses and re-serializes table alignment and rich inline marks cleanly', () => {
    const md = [
      '| 默认对齐 | 左对齐 | 居中对齐 | 右对齐 |',
      '| --- | :--- | :---: | ---: |',
      '| 文本 | 文本 | 文本 | 文本 |',
      '| **加粗** | *斜体* | `代码` | [链接](https://example.com) |',
    ].join('\n');

    const { doc } = parseMarkdownToDoc(md);
    const table = doc.firstChild!;
    expect(table.type.name).toBe(MarkdownNode.Table);
    expect(table.childCount).toBe(3);

    const headerRow = table.child(0);
    expect(headerRow.child(0).attrs.align).toBeNull();
    expect(headerRow.child(1).attrs.align).toBe(TableAlign.Left);
    expect(headerRow.child(2).attrs.align).toBe(TableAlign.Center);
    expect(headerRow.child(3).attrs.align).toBe(TableAlign.Right);

    // Edit cell (1, 0) "文本" -> "修改后的文本" and force table serialization (no snapshot)
    const state = EditorState.create({ doc });
    let cellTextPos = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === '文本' && cellTextPos < 0) {
        cellTextPos = pos;
        return false;
      }
      return true;
    });
    const tr = state.tr.insertText('修改后的文本', cellTextPos, cellTextPos + 2);
    const serialized = serializeDocToMarkdown(tr.doc);

    expect(serialized).toContain('| --- | :--- | :---: | ---: |');
    expect(serialized).toContain('| 修改后的文本 | 文本 | 文本 | 文本 |');
    expect(serialized).toContain('| **加粗** | *斜体* | `代码` | [链接](https://example.com) |');
  });

  test('preserves multi-line <br> cells, escaped pipes, and inline code <br> inside tables', () => {
    const md = [
      '| 项目 | 说明 | 示例 |',
      '| --- | --- | --- |',
      '| 多行单元格 | 第一行<br>第二行<br>第三行 | `a`<br>`b`<br>`c` |',
      '| 转义竖线 | 写法 `\\|` | a \\| b |',
      '| 单元格内列表 | 可用 `<br>` 模拟 | • 项 1<br>• 项 2 |',
    ].join('\n');

    const { doc } = parseMarkdownToDoc(md);
    const table = doc.firstChild!;
    expect(table.type.name).toBe(MarkdownNode.Table);
    expect(table.childCount).toBe(4);

    // Row 1 cell 1 has two hard_break nodes ("第一行", <br>, "第二行", <br>, "第三行").
    const multiLinePara = table.child(1).child(1).firstChild!;
    let breakCount = 0;
    multiLinePara.forEach(child => {
      if (child.type.name === MarkdownNode.HardBreak) breakCount++;
    });
    expect(breakCount).toBe(2);

    // Row 2 cell 2 contains literal pipe "a | b" in the editor (no raw backslash shown to user!).
    expect(table.child(2).child(2).textContent).toBe('a | b');
    // Row 3 cell 1 contains literal `<br>` inside inline code (not converted to a break!).
    expect(table.child(3).child(1).textContent).toBe('可用 <br> 模拟');

    // Re-serialize without snapshot (simulating edited table) and re-parse to verify valid GFM!
    const serialized = serializeDocToMarkdown(doc);
    expect(serialized).toContain('第一行<br>第二行<br>第三行');
    expect(serialized).toContain('a \\| b');
    expect(serialized).toContain('`\\|`');
    expect(serialized).toContain('`<br>`');

    const reparsed = parseMarkdownToDoc(serialized);
    expect(reparsed.doc.firstChild!.childCount).toBe(4);
    expect(reparsed.doc.firstChild!.child(2).child(2).textContent).toBe('a | b');
  });

  test('escapes backslashes and pipes cleanly in table inline code and image alt text', () => {
    const codeMark = markdownWysiwygSchema.marks[MarkdownMark.Code].create();
    const cellWithCode = (text: string) => markdownWysiwygSchema.nodes[MarkdownNode.TableCell].create(
      null,
      markdownWysiwygSchema.nodes[MarkdownNode.Paragraph].create(null, markdownWysiwygSchema.text(text, [codeMark])),
    );
    const cellWithImage = (alt: string) => markdownWysiwygSchema.nodes[MarkdownNode.TableCell].create(
      null,
      markdownWysiwygSchema.nodes[MarkdownNode.Paragraph].create(
        null,
        markdownWysiwygSchema.nodes[MarkdownNode.Image].create({ alt, src: 'https://example.com/a.png', title: null }),
      ),
    );
    const headerRow = markdownWysiwygSchema.nodes[MarkdownNode.TableRow].create(null, [
      markdownWysiwygSchema.nodes[MarkdownNode.TableHeader].create(
        null,
        markdownWysiwygSchema.nodes[MarkdownNode.Paragraph].create(null, markdownWysiwygSchema.text('Code')),
      ),
      markdownWysiwygSchema.nodes[MarkdownNode.TableHeader].create(
        null,
        markdownWysiwygSchema.nodes[MarkdownNode.Paragraph].create(null, markdownWysiwygSchema.text('Image')),
      ),
    ]);
    const table = markdownWysiwygSchema.nodes[MarkdownNode.Table].create(null, [
      headerRow,
      markdownWysiwygSchema.nodes[MarkdownNode.TableRow].create(null, [
        cellWithCode('a\\|b'),
        cellWithImage('a\\b [c] | d\\'),
      ]),
      markdownWysiwygSchema.nodes[MarkdownNode.TableRow].create(null, [
        cellWithCode('a\\\\|b'),
        cellWithImage('tail\\'),
      ]),
    ]);
    const doc = markdownWysiwygSchema.nodes[MarkdownNode.Doc].create(null, [table]);
    const serialized = serializeDocToMarkdown(doc);

    expect(serialized).toContain('`a\\|b`');
    expect(serialized).toContain('`a\\\\\\|b`');
    expect(serialized).toContain('![a\\\\b \\[c\\] \\| d\\\\](https://example.com/a.png)');
    expect(serialized).toContain('![tail\\\\](https://example.com/a.png)');

    const reparsed = parseMarkdownToDoc(serialized);
    const reparsedTable = reparsed.doc.firstChild!;
    expect(reparsedTable.type.name).toBe(MarkdownNode.Table);
    expect(reparsedTable.childCount).toBe(3);
    expect(reparsedTable.child(1).childCount).toBe(2);
    expect(reparsedTable.child(2).childCount).toBe(2);
    expect(reparsedTable.child(2).child(0).textContent).toBe('a\\\\|b');
    const firstImg = reparsedTable.child(1).child(1).firstChild!.firstChild!;
    expect(firstImg.type.name).toBe(MarkdownNode.Image);
    expect(firstImg.attrs.alt).toBe('a\\b [c] | d\\');
    const secondImg = reparsedTable.child(2).child(1).firstChild!.firstChild!;
    expect(secondImg.type.name).toBe(MarkdownNode.Image);
    expect(secondImg.attrs.alt).toBe('tail\\');
  });
});

describe('WYSIWYG Markdown bridge: math, lists, code blocks, links, security', () => {
  test('parses inline/block math and keeps Pandoc currency literal', () => {
    const md = [
      '价格 $3/$15，公式 $E=mc^2$ 以及 \\(a+b\\)。',
      '',
      '$$',
      '\\int_0^1 x^2 dx',
      '$$',
      '',
      '\\[',
      'y = mx + b',
      '\\]',
    ].join('\n');

    const { doc } = parseMarkdownToDoc(md);
    const para = doc.child(0);
    const maths: { latex: string; delimiter: string }[] = [];
    para.forEach(child => {
      if (child.type.name === MarkdownNode.MathInline) {
        maths.push({ latex: child.attrs.latex, delimiter: child.attrs.delimiter });
      }
    });
    expect(maths).toEqual([
      { latex: 'E=mc^2', delimiter: MathDelimiter.Dollar },
      { latex: 'a+b', delimiter: MathDelimiter.Paren },
    ]);
    expect(para.textContent).toContain('$3/$15');
    expect(doc.child(1).type.name).toBe(MarkdownNode.MathBlock);
    expect(doc.child(1).attrs.delimiter).toBe(MathDelimiter.DoubleDollar);
    expect(doc.child(2).type.name).toBe(MarkdownNode.MathBlock);
    expect(doc.child(2).attrs.delimiter).toBe(MathDelimiter.Bracket);

    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('$E=mc^2$');
    expect(out).toContain('\\(a+b\\)');
    expect(out).toContain('$$\n\\int_0^1 x^2 dx\n$$');
    expect(out).toContain('\\[\ny = mx + b\n\\]');
  });

  test('round-trips nested bullet, ordered, and task lists cleanly', () => {
    const md = [
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '',
      '1. 第一步',
      '   - 子项 A',
      '   - 子项 B',
      '2. 第二步',
    ].join('\n');

    const { doc } = parseMarkdownToDoc(md);
    expect(doc.child(0).type.name).toBe(MarkdownNode.TaskList);
    expect(doc.child(0).child(0).attrs.checked).toBe(true);
    expect(doc.child(0).child(1).attrs.checked).toBe(false);
    expect(doc.child(1).type.name).toBe(MarkdownNode.OrderedList);

    const serialized = serializeDocToMarkdown(doc);
    expect(serialized).toContain('- [x] 已完成任务\n- [ ] 待办任务');
    expect(serialized).toContain('1. 第一步\n   - 子项 A\n   - 子项 B\n2. 第二步');
  });

  test('uses dynamic fence length when code blocks contain triple backticks', () => {
    const codeNode = markdownWysiwygSchema.nodes[MarkdownNode.CodeBlock].create(
      { language: 'markdown' },
      markdownWysiwygSchema.text('```ts\nconst x = 1;\n```'),
    );
    const doc = markdownWysiwygSchema.nodes[MarkdownNode.Doc].create(null, [codeNode]);
    const serialized = serializeDocToMarkdown(doc);
    expect(serialized).toBe('````markdown\n```ts\nconst x = 1;\n```\n````\n');
  });

  test('resolves reference links/images and blocks unsafe javascript: URLs', () => {
    const md = [
      '看 [文档][doc] 和 [坏链接](javascript:alert(1)) 与 ![图][pic]。',
      '',
      '[doc]: https://example.com/docs "说明"',
      '[pic]: ./assets/demo.png "封面"',
    ].join('\n');

    const { doc } = parseMarkdownToDoc(md);
    const para = doc.child(0);
    const links: { text: string; href: string }[] = [];
    const images: { src: string; alt: string }[] = [];
    para.forEach(child => {
      const linkMark = child.marks.find(m => m.type.name === MarkdownMark.Link);
      if (linkMark && child.isText) links.push({ text: child.text ?? '', href: String(linkMark.attrs.href) });
      if (child.type.name === MarkdownNode.Image) {
        images.push({ src: String(child.attrs.src), alt: String(child.attrs.alt) });
      }
    });
    expect(links).toEqual([{ text: '文档', href: 'https://example.com/docs' }]);
    expect(images).toEqual([{ src: './assets/demo.png', alt: '图' }]);
  });

  test('parses pasted Markdown fragments without frontmatter', () => {
    const fragment = parseMarkdownFragment('## 小标题\n\n- **重点**内容');
    expect(fragment.childCount).toBe(2);
    expect(fragment.child(0).type.name).toBe(MarkdownNode.Heading);
    expect(fragment.child(1).type.name).toBe(MarkdownNode.BulletList);
  });
});
