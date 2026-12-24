import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import type { Node as PmNode } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

import { MarkdownNode } from './schema';

const codeHighlightKey = new PluginKey<DecorationSet>('markdownWysiwygCodeHighlight');

/** Same semantic token classes as markdownEditor.css so code blocks match light/dark themes. */
const codeHighlighter = tagHighlighter([
  { tag: tags.keyword, class: 'md-tok-keyword' },
  { tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName], class: 'md-tok-name' },
  { tag: [tags.function(tags.variableName), tags.labelName], class: 'md-tok-function' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], class: 'md-tok-constant' },
  { tag: [tags.definition(tags.name), tags.separator], class: 'md-tok-definition' },
  {
    tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation, tags.modifier, tags.self, tags.namespace],
    class: 'md-tok-type',
  },
  { tag: [tags.operator, tags.operatorKeyword, tags.escape, tags.regexp, tags.special(tags.string)], class: 'md-tok-operator' },
  { tag: tags.url, class: 'md-tok-url' },
  { tag: [tags.meta, tags.comment], class: 'md-tok-comment' },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], class: 'md-tok-atom' },
  { tag: [tags.string, tags.inserted], class: 'md-tok-string' },
  { tag: tags.processingInstruction, class: 'md-tok-mark' },
  { tag: tags.invalid, class: 'md-tok-invalid' },
]);

const loadedLanguages = new Map<string, LanguageSupport | null>();
const pendingLanguages = new Map<string, Promise<void>>();

function normalizeLanguageName(raw: string): string {
  const token = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!token || token === 'text' || token === 'plain' || token === 'plaintext' || token === 'mermaid') {
    return '';
  }
  return token;
}

function getOrLoadLanguage(langName: string, onLoaded: () => void): LanguageSupport | null {
  const normalized = normalizeLanguageName(langName);
  if (!normalized) return null;
  if (loadedLanguages.has(normalized)) {
    return loadedLanguages.get(normalized) ?? null;
  }
  const desc = LanguageDescription.matchLanguageName(languages, normalized, true);
  if (!desc) {
    loadedLanguages.set(normalized, null);
    return null;
  }
  if (!pendingLanguages.has(normalized)) {
    const task = desc.load()
      .then(support => {
        loadedLanguages.set(normalized, support);
      })
      .catch(() => {
        loadedLanguages.set(normalized, null);
      })
      .finally(() => {
        pendingLanguages.delete(normalized);
        onLoaded();
      });
    pendingLanguages.set(normalized, task);
  }
  return null;
}

function buildCodeDecorations(doc: PmNode, onLanguageLoaded: () => void): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== MarkdownNode.CodeBlock) return true;
    const text = node.textContent;
    if (!text) return false;
    const support = getOrLoadLanguage(String(node.attrs.language ?? ''), onLanguageLoaded);
    if (!support) return false;
    const tree = support.language.parser.parse(text);
    const startOffset = pos + 1;
    highlightTree(tree, codeHighlighter, (from, to, classes) => {
      if (classes && from < to) {
        decorations.push(Decoration.inline(startOffset + from, startOffset + to, { class: classes }));
      }
    });
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export function createCodeHighlightPlugin(): Plugin {
  let activeView: EditorView | null = null;
  const triggerRefresh = () => {
    if (activeView && !activeView.isDestroyed) {
      activeView.dispatch(activeView.state.tr.setMeta(codeHighlightKey, { reload: true }));
    }
  };

  return new Plugin<DecorationSet>({
    key: codeHighlightKey,
    state: {
      init: (_config, state) => buildCodeDecorations(state.doc, triggerRefresh),
      apply: (tr, prev) => {
        if (tr.docChanged || tr.getMeta(codeHighlightKey)?.reload) {
          return buildCodeDecorations(tr.doc, triggerRefresh);
        }
        return prev;
      },
    },
    view(view) {
      activeView = view;
      return {
        destroy() {
          if (activeView === view) activeView = null;
        },
      };
    },
    props: {
      decorations(state) {
        return codeHighlightKey.getState(state) ?? DecorationSet.empty;
      },
    },
  });
}
