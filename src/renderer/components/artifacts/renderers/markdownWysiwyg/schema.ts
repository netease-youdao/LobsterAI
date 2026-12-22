import { type MarkSpec, type NodeSpec, Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';

import { safeUrlTransform } from '@/components/MarkdownContent';

export const MarkdownNode = {
  Doc: 'doc',
  Frontmatter: 'frontmatter',
  Paragraph: 'paragraph',
  Heading: 'heading',
  Blockquote: 'blockquote',
  BulletList: 'bullet_list',
  OrderedList: 'ordered_list',
  TaskList: 'task_list',
  ListItem: 'list_item',
  TaskItem: 'task_item',
  CodeBlock: 'code_block',
  HorizontalRule: 'horizontal_rule',
  Table: 'table',
  TableRow: 'table_row',
  TableHeader: 'table_header',
  TableCell: 'table_cell',
  Image: 'image',
  HardBreak: 'hard_break',
  MathInline: 'math_inline',
  MathBlock: 'math_block',
  HtmlBlock: 'html_block',
  HtmlInline: 'html_inline',
  FootnoteRef: 'footnote_ref',
  FootnoteDef: 'footnote_def',
  LinkDefinitions: 'link_definitions',
  Text: 'text',
} as const;
export type MarkdownNode = typeof MarkdownNode[keyof typeof MarkdownNode];

export const MarkdownMark = {
  Strong: 'strong',
  Em: 'em',
  Strike: 'strike',
  Code: 'code',
  Link: 'link',
} as const;
export type MarkdownMark = typeof MarkdownMark[keyof typeof MarkdownMark];

export const TableAlign = {
  Left: 'left',
  Center: 'center',
  Right: 'right',
} as const;
export type TableAlign = typeof TableAlign[keyof typeof TableAlign];

export const MathDelimiter = {
  Dollar: '$',
  DoubleDollar: '$$',
  Paren: '\\(',
  Bracket: '\\[',
} as const;
export type MathDelimiter = typeof MathDelimiter[keyof typeof MathDelimiter];

function parseTableAlign(value: string | null | undefined): TableAlign | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === TableAlign.Left || normalized === TableAlign.Center || normalized === TableAlign.Right) {
    return normalized;
  }
  return null;
}

const tableSpec = tableNodes({
  tableGroup: 'block',
  cellContent: `${MarkdownNode.Paragraph}+`,
  cellAttributes: {
    align: {
      default: null,
      getFromDOM: dom => parseTableAlign(
        dom.getAttribute('data-align') || dom.style.textAlign || dom.getAttribute('align'),
      ),
      setDOMAttr: (value, attrs) => {
        const align = typeof value === 'string' ? parseTableAlign(value) : null;
        if (!align) return;
        attrs['data-align'] = align;
        attrs.style = `${attrs.style ? `${attrs.style};` : ''}text-align:${align}`;
      },
    },
  },
});

const nodes: Record<string, NodeSpec> = {
  [MarkdownNode.Doc]: {
    content: `${MarkdownNode.Frontmatter}? block+`,
  },

  [MarkdownNode.Frontmatter]: {
    atom: true,
    selectable: true,
    defining: true,
    attrs: {
      raw: { default: '' },
    },
    parseDOM: [{
      tag: 'div[data-md-frontmatter]',
      getAttrs: dom => ({ raw: (dom as HTMLElement).getAttribute('data-md-frontmatter') ?? '' }),
    }],
    toDOM: node => ['div', { 'data-md-frontmatter': node.attrs.raw, class: 'mdw-frontmatter' }],
  },

  [MarkdownNode.Paragraph]: {
    content: 'inline*',
    group: 'block',
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', 0],
  },

  [MarkdownNode.Heading]: {
    attrs: { level: { default: 1 } },
    content: 'inline*',
    group: 'block',
    defining: true,
    parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: `h${level}`, attrs: { level } })),
    toDOM: node => [`h${node.attrs.level}`, 0],
  },

  [MarkdownNode.Blockquote]: {
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },

  [MarkdownNode.BulletList]: {
    content: `(${MarkdownNode.ListItem} | ${MarkdownNode.TaskItem})+`,
    group: 'block',
    attrs: { tight: { default: true } },
    parseDOM: [{
      tag: 'ul:not([data-task-list])',
      getAttrs: dom => ({ tight: (dom as HTMLElement).getAttribute('data-tight') !== 'false' }),
    }],
    toDOM: node => ['ul', node.attrs.tight ? { 'data-tight': 'true' } : {}, 0],
  },

  [MarkdownNode.OrderedList]: {
    content: `${MarkdownNode.ListItem}+`,
    group: 'block',
    attrs: {
      order: { default: 1 },
      tight: { default: true },
    },
    parseDOM: [{
      tag: 'ol',
      getAttrs: dom => {
        const el = dom as HTMLElement;
        const start = el.hasAttribute('start') ? Number.parseInt(el.getAttribute('start') ?? '1', 10) : 1;
        return {
          order: Number.isFinite(start) && start >= 0 ? start : 1,
          tight: el.getAttribute('data-tight') !== 'false',
        };
      },
    }],
    toDOM: node => [
      'ol',
      {
        ...(node.attrs.order !== 1 ? { start: String(node.attrs.order) } : {}),
        ...(node.attrs.tight ? { 'data-tight': 'true' } : {}),
      },
      0,
    ],
  },

  [MarkdownNode.TaskList]: {
    content: `${MarkdownNode.TaskItem}+`,
    group: 'block',
    attrs: { tight: { default: true } },
    parseDOM: [{
      tag: 'ul[data-task-list]',
      getAttrs: dom => ({ tight: (dom as HTMLElement).getAttribute('data-tight') !== 'false' }),
    }],
    toDOM: node => ['ul', { 'data-task-list': 'true', class: 'mdw-task-list', ...(node.attrs.tight ? { 'data-tight': 'true' } : {}) }, 0],
  },

  [MarkdownNode.ListItem]: {
    content: `${MarkdownNode.Paragraph} block*`,
    defining: true,
    parseDOM: [{ tag: 'li:not([data-task-item])' }],
    toDOM: () => ['li', 0],
  },

  [MarkdownNode.TaskItem]: {
    content: `${MarkdownNode.Paragraph} block*`,
    defining: true,
    attrs: { checked: { default: false } },
    parseDOM: [{
      tag: 'li[data-task-item]',
      getAttrs: dom => ({ checked: (dom as HTMLElement).getAttribute('data-checked') === 'true' }),
    }],
    toDOM: node => [
      'li',
      {
        'data-task-item': 'true',
        'data-checked': node.attrs.checked ? 'true' : 'false',
        class: `mdw-task-item${node.attrs.checked ? ' mdw-task-checked' : ''}`,
      },
      0,
    ],
  },

  [MarkdownNode.CodeBlock]: {
    content: 'text*',
    group: 'block',
    code: true,
    defining: true,
    marks: '',
    attrs: { language: { default: '' } },
    parseDOM: [{
      tag: 'pre',
      preserveWhitespace: 'full',
      getAttrs: dom => {
        const el = dom as HTMLElement;
        const code = el.querySelector('code');
        const langClass = code?.className ?? el.className ?? '';
        const match = /\blanguage-([^\s]+)/.exec(langClass);
        return { language: el.getAttribute('data-language') ?? match?.[1] ?? '' };
      },
    }],
    toDOM: node => [
      'pre',
      { class: 'mdw-code-block', 'data-language': node.attrs.language || '' },
      ['code', node.attrs.language ? { class: `language-${node.attrs.language}` } : {}, 0],
    ],
  },

  [MarkdownNode.HorizontalRule]: {
    group: 'block',
    selectable: true,
    parseDOM: [{ tag: 'hr' }],
    toDOM: () => ['hr', { class: 'mdw-hr' }],
  },

  ...tableSpec,

  [MarkdownNode.MathBlock]: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: {
      latex: { default: '' },
      delimiter: { default: MathDelimiter.DoubleDollar },
    },
    parseDOM: [{
      tag: 'div[data-md-math-block]',
      getAttrs: dom => ({
        latex: (dom as HTMLElement).getAttribute('data-md-math-block') ?? '',
        delimiter: (dom as HTMLElement).getAttribute('data-delimiter') || MathDelimiter.DoubleDollar,
      }),
    }],
    toDOM: node => [
      'div',
      {
        'data-md-math-block': node.attrs.latex,
        'data-delimiter': node.attrs.delimiter,
        class: 'mdw-math-block',
      },
    ],
  },

  [MarkdownNode.HtmlBlock]: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: { raw: { default: '' } },
    parseDOM: [{
      tag: 'div[data-md-html-block]',
      getAttrs: dom => ({ raw: (dom as HTMLElement).getAttribute('data-md-html-block') ?? '' }),
    }],
    toDOM: node => ['div', { 'data-md-html-block': node.attrs.raw, class: 'mdw-html-block' }],
  },

  [MarkdownNode.FootnoteDef]: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: {
      identifier: { default: '' },
      label: { default: '' },
      raw: { default: '' },
    },
    parseDOM: [{
      tag: 'div[data-md-footnote-def]',
      getAttrs: dom => {
        const el = dom as HTMLElement;
        return {
          identifier: el.getAttribute('data-identifier') ?? '',
          label: el.getAttribute('data-label') ?? '',
          raw: el.getAttribute('data-md-footnote-def') ?? '',
        };
      },
    }],
    toDOM: node => [
      'div',
      {
        'data-md-footnote-def': node.attrs.raw,
        'data-identifier': node.attrs.identifier,
        'data-label': node.attrs.label,
        class: 'mdw-footnote-def',
      },
    ],
  },

  [MarkdownNode.LinkDefinitions]: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: { raw: { default: '' } },
    parseDOM: [{
      tag: 'div[data-md-link-defs]',
      getAttrs: dom => ({ raw: (dom as HTMLElement).getAttribute('data-md-link-defs') ?? '' }),
    }],
    toDOM: node => ['div', { 'data-md-link-defs': node.attrs.raw, class: 'mdw-link-defs' }],
  },

  [MarkdownNode.Image]: {
    inline: true,
    group: 'inline',
    draggable: true,
    attrs: {
      src: { default: '' },
      alt: { default: '' },
      title: { default: null },
    },
    parseDOM: [{
      tag: 'img[src]',
      getAttrs: dom => {
        const el = dom as HTMLElement;
        return {
          src: el.getAttribute('data-md-src') ?? el.getAttribute('src') ?? '',
          alt: el.getAttribute('alt') ?? '',
          title: el.getAttribute('title') || null,
        };
      },
    }],
    toDOM: node => [
      'img',
      {
        src: node.attrs.src,
        'data-md-src': node.attrs.src,
        alt: node.attrs.alt,
        ...(node.attrs.title ? { title: node.attrs.title } : {}),
        class: 'mdw-image',
      },
    ],
  },

  [MarkdownNode.HardBreak]: {
    inline: true,
    group: 'inline',
    selectable: false,
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },

  [MarkdownNode.MathInline]: {
    inline: true,
    group: 'inline',
    atom: true,
    selectable: true,
    attrs: {
      latex: { default: '' },
      delimiter: { default: MathDelimiter.Dollar },
    },
    parseDOM: [{
      tag: 'span[data-md-math-inline]',
      getAttrs: dom => ({
        latex: (dom as HTMLElement).getAttribute('data-md-math-inline') ?? '',
        delimiter: (dom as HTMLElement).getAttribute('data-delimiter') || MathDelimiter.Dollar,
      }),
    }],
    toDOM: node => [
      'span',
      {
        'data-md-math-inline': node.attrs.latex,
        'data-delimiter': node.attrs.delimiter,
        class: 'mdw-math-inline',
      },
    ],
  },

  [MarkdownNode.HtmlInline]: {
    inline: true,
    group: 'inline',
    atom: true,
    selectable: true,
    attrs: { raw: { default: '' } },
    parseDOM: [{
      tag: 'span[data-md-html-inline]',
      getAttrs: dom => ({ raw: (dom as HTMLElement).getAttribute('data-md-html-inline') ?? '' }),
    }],
    toDOM: node => ['span', { 'data-md-html-inline': node.attrs.raw, class: 'mdw-html-inline' }],
  },

  [MarkdownNode.FootnoteRef]: {
    inline: true,
    group: 'inline',
    atom: true,
    selectable: true,
    attrs: {
      identifier: { default: '' },
      label: { default: '' },
    },
    parseDOM: [{
      tag: 'sup[data-md-footnote-ref]',
      getAttrs: dom => ({
        identifier: (dom as HTMLElement).getAttribute('data-identifier') ?? '',
        label: (dom as HTMLElement).getAttribute('data-label') ?? '',
      }),
    }],
    toDOM: node => [
      'sup',
      {
        'data-md-footnote-ref': 'true',
        'data-identifier': node.attrs.identifier,
        'data-label': node.attrs.label,
        class: 'mdw-footnote-ref',
      },
      `[${node.attrs.label || node.attrs.identifier}]`,
    ],
  },

  [MarkdownNode.Text]: {
    group: 'inline',
  },
};

const marks: Record<string, MarkSpec> = {
  [MarkdownMark.Link]: {
    attrs: {
      href: { default: '' },
      title: { default: null },
    },
    inclusive: false,
    parseDOM: [{
      tag: 'a[href]',
      getAttrs: dom => {
        const el = dom as HTMLElement;
        const href = safeUrlTransform(el.getAttribute('href') ?? '');
        return href ? { href, title: el.getAttribute('title') || null } : false;
      },
    }],
    toDOM: mark => [
      'a',
      {
        href: safeUrlTransform(mark.attrs.href ?? ''),
        ...(mark.attrs.title ? { title: mark.attrs.title } : {}),
        class: 'mdw-link',
      },
      0,
    ],
  },

  [MarkdownMark.Strong]: {
    parseDOM: [
      { tag: 'strong' },
      {
        tag: 'b',
        getAttrs: dom => ((dom as HTMLElement).style.fontWeight !== 'normal' ? null : false),
      },
      {
        style: 'font-weight',
        getAttrs: value => (/^(bold(er)?|[5-9]\d{2,})$/.test(String(value)) ? null : false),
      },
    ],
    toDOM: () => ['strong', 0],
  },

  [MarkdownMark.Em]: {
    parseDOM: [
      { tag: 'i' },
      { tag: 'em' },
      { style: 'font-style=italic' },
    ],
    toDOM: () => ['em', 0],
  },

  [MarkdownMark.Strike]: {
    parseDOM: [
      { tag: 'del' },
      { tag: 's' },
      { tag: 'strike' },
      {
        style: 'text-decoration',
        getAttrs: value => (String(value).includes('line-through') ? null : false),
      },
    ],
    toDOM: () => ['del', 0],
  },

  [MarkdownMark.Code]: {
    code: true,
    parseDOM: [{ tag: 'code' }],
    toDOM: () => ['code', { class: 'mdw-inline-code' }, 0],
  },
};

export const markdownWysiwygSchema = new Schema({ nodes, marks });
