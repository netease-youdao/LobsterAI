import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

interface SpeechNode {
  type: string;
  value?: string;
  url?: string;
  children?: SpeechNode[];
}

const NodeType = {
  Code: 'code', Html: 'html', Image: 'image', ImageReference: 'imageReference', Definition: 'definition',
  FootnoteDefinition: 'footnoteDefinition', FootnoteReference: 'footnoteReference', Text: 'text',
  InlineCode: 'inlineCode', Math: 'math', InlineMath: 'inlineMath', Break: 'break', Link: 'link',
  Root: 'root', Blockquote: 'blockquote', List: 'list', ListItem: 'listItem', Table: 'table', TableRow: 'tableRow',
} as const;

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

const textOf = (node: SpeechNode): string => {
  switch (node.type) {
    case NodeType.Code:
    case NodeType.Html:
    case NodeType.Image:
    case NodeType.ImageReference:
    case NodeType.Definition:
    case NodeType.FootnoteDefinition:
    case NodeType.FootnoteReference:
      return '';
    case NodeType.Text:
    case NodeType.InlineCode:
    case NodeType.Math:
    case NodeType.InlineMath:
      return node.value ?? '';
    case NodeType.Break:
      return '\n';
    case NodeType.Link: {
      const label = node.children?.map(textOf).join('') ?? '';
      return label === node.url && /^(?:https?:|file:|mailto:)/i.test(label) ? '' : label;
    }
    case NodeType.Root:
    case NodeType.Blockquote:
    case NodeType.List:
    case NodeType.ListItem:
    case NodeType.Table:
      return node.children?.map(textOf).filter(Boolean).join('\n') ?? '';
    case NodeType.TableRow:
      return node.children?.map(textOf).filter(Boolean).join(', ') ?? '';
    default:
      return node.children?.map(textOf).join('') ?? '';
  }
};

/** Check the parsed Markdown without building the full string for playback. */
export function hasMessageSpeechNode(node: SpeechNode): boolean {
  // Links and hidden subtrees need the same label/URL and exclusion rules as playback.
  if (node.type === NodeType.Link || !node.children || node.type === NodeType.FootnoteDefinition) {
    return Boolean(textOf(node).trim());
  }
  return node.children.some(hasMessageSpeechNode);
}

export function hasMessageSpeechText(markdown: string): boolean {
  return hasMessageSpeechNode(parser.parse(markdown));
}

/** Read answer prose, preserving link labels and inline identifiers without reading code or media. */
export function getMessageSpeechText(markdown: string): string {
  return textOf(parser.parse(markdown) as SpeechNode)
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
