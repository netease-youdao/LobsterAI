import 'katex/contrib/mhchem';

import type { Element, Nodes, Parents, Root } from 'hast';
import { type Components, toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { urlAttributes } from 'html-url-attributes';
import type { ComponentType, JSX, ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
// @ts-ignore rehype-katex ships ESM types that conflict with unified's strict plugin overload
import rehypeKatex from 'rehype-katex';
// @ts-ignore remark-gfm plugin tuple typing differs across unified minor versions
import remarkGfm from 'remark-gfm';
// @ts-ignore remark-math plugin typing differs across unified minor versions
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

import { remarkDetailsBlocks } from './remarkDetailsBlocks';
import { remarkMarkdownLayout } from './remarkMarkdownLayout';
import { remarkPandocInlineMath } from './remarkPandocInlineMath';

export type MarkdownUrlTransform = (
  url: string,
  key: string,
  node: Readonly<Element>,
) => string;

export type MarkdownComponents = {
  [Key in keyof JSX.IntrinsicElements]?: ComponentType<any> | keyof JSX.IntrinsicElements;
};

export interface RenderMarkdownOptions {
  components: MarkdownComponents;
  urlTransform: MarkdownUrlTransform;
  deferMath?: boolean;
}

const MATH_FENCE_HINT_RE = /math/i;

// Pre-frozen singleton unified pipelines avoid rebuilding and freezing all
// remark/rehype plugins on every rendered Markdown block or chunk.
const FULL_MARKDOWN_PROCESSOR = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkMath)
  .use(remarkPandocInlineMath)
  .use(remarkDetailsBlocks)
  .use(remarkMarkdownLayout)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeKatex)
  .freeze();

const NO_MATH_MARKDOWN_PROCESSOR = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkDetailsBlocks)
  .use(remarkMarkdownLayout)
  .use(remarkRehype, { allowDangerousHtml: true })
  .freeze();

const mightContainMath = (source: string): boolean => (
  source.includes('$') || MATH_FENCE_HINT_RE.test(source)
);

const sanitizeHastTree = (
  tree: Root,
  urlTransform: MarkdownUrlTransform,
): void => {
  visit(tree, (node: Nodes, index: number | undefined, parent: Parents | undefined) => {
    const rawNode = node as { type: string; value?: string };
    if (rawNode.type === 'raw' && parent && typeof index === 'number') {
      parent.children[index] = { type: 'text', value: rawNode.value ?? '' };
      return index;
    }

    if (node.type === 'element' && node.properties) {
      for (const key in urlAttributes) {
        if (
          Object.prototype.hasOwnProperty.call(urlAttributes, key)
          && Object.prototype.hasOwnProperty.call(node.properties, key)
        ) {
          const value = node.properties[key];
          const allowedTags = urlAttributes[key];
          if (allowedTags === null || allowedTags.includes(node.tagName)) {
            node.properties[key] = urlTransform(String(value ?? ''), key, node);
          }
        }
      }
    }
    return undefined;
  });
};

/**
 * Build a sanitized syntax tree that can be reused independently of a React mount.
 */
export const parseMarkdownTree = (
  source: string,
  options: Omit<RenderMarkdownOptions, 'components'>,
  onParsed?: (tree: ReturnType<typeof FULL_MARKDOWN_PROCESSOR.parse>) => void,
): Root => {
  const processor = options.deferMath || !mightContainMath(source)
    ? NO_MATH_MARKDOWN_PROCESSOR
    : FULL_MARKDOWN_PROCESSOR;
  const mdast = processor.parse(source);
  onParsed?.(mdast);
  const hast = processor.runSync(mdast) as Root;
  sanitizeHastTree(hast, options.urlTransform);
  return hast;
};

export const markdownTreeToJsx = (tree: Root, components: MarkdownComponents): ReactElement => (
  toJsxRuntime(tree, {
    Fragment,
    components: components as Partial<Components>,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true,
  })
);

export const renderMarkdownToJsx = (source: string, options: RenderMarkdownOptions): ReactElement =>
  markdownTreeToJsx(parseMarkdownTree(source, options), options.components);
