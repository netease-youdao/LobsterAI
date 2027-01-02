import React, { lazy, Suspense } from 'react';

import { i18nService } from '@/services/i18n';
import { officeBridge } from '@/services/office/officeFormats';
import type { SlidesChatReference } from '@/services/office/slides/slidesEditorSession';
import type { Artifact } from '@/types/artifact';

import { CoworkSelectedTextSource } from '../../../../../shared/cowork/selectedText';
import { OfficeEditorId } from '../../../../../shared/office/core/officeEditor';
import { officeEditorForPath } from '../../../../../shared/office/editors';
import { type ArtifactSelectedTextContext, artifactSnippet } from '../../artifactSelectedText';
import { normalizeLocalFilePath } from '../documentFileContent';
import { SheetRenderer } from './sheet/SheetRenderer';
import { PptxPreview } from './slides/PptxPreview';
import { DocxPreview } from './word/DocxPreview';

const t = (key: string) => i18nService.t(key);

function createCachedLazy<Props extends object>(loader: () => Promise<{ default: React.ComponentType<Props> }>) {
  let resolved: React.ComponentType<Props> | null = null;
  let pending: Promise<{ default: React.ComponentType<Props> }> | null = null;
  const load = () => {
    if (!pending) {
      pending = loader()
        .then(module => {
          resolved = module.default;
          return module;
        })
        .catch(error => {
          pending = null;
          throw error;
        });
    }
    return pending;
  };
  const LazyComponent = lazy(load);
  return {
    getResolved: () => resolved,
    LazyComponent,
  };
}

const wordPanelLoader = createCachedLazy(() => import('./word/WordPanel'));
const sheetFileEditorLoader = createCachedLazy(() => import('./sheet/SheetFileEditor'));
const slidesFileEditorLoader = createCachedLazy(() => import('./slides/SlidesFileEditor'));

const WordPanel: React.FC<React.ComponentProps<typeof wordPanelLoader.LazyComponent>> = (props) => {
  const Resolved = wordPanelLoader.getResolved();
  return Resolved ? <Resolved {...props} /> : <wordPanelLoader.LazyComponent {...props} />;
};
const SheetFileEditor: React.FC<React.ComponentProps<typeof sheetFileEditorLoader.LazyComponent>> = (props) => {
  const Resolved = sheetFileEditorLoader.getResolved();
  return Resolved ? <Resolved {...props} /> : <sheetFileEditorLoader.LazyComponent {...props} />;
};
const SlidesFileEditor: React.FC<React.ComponentProps<typeof slidesFileEditorLoader.LazyComponent>> = (props) => {
  const Resolved = slidesFileEditorLoader.getResolved();
  return Resolved ? <Resolved {...props} /> : <slidesFileEditorLoader.LazyComponent {...props} />;
};

/** Where an excerpt of a presentation comes from, e.g. "第 2 张幻灯片 · 标题 1 #2". */
const slidesReferenceTitle = (reference: SlidesChatReference): string => t('slidesChatReference')
  .replace('{slide}', String(reference.slide))
  .replace('{shape}', `${reference.shapeName} #${reference.shapeId}`.trim());

interface EditorProps {
  artifact: Artifact;
  filePath: string;
  /** The read-only preview, offered when the file cannot be edited. */
  preview: React.ReactNode;
  selectedTextContext?: ArtifactSelectedTextContext;
}

/** How the artifact panel shows one editor's files. */
interface OfficeEditorView {
  loading: string;
  /** Read-only rendering, used where the live editor is unavailable. */
  preview: (artifact: Artifact) => React.ReactElement;
  /** The live editor, loaded on first use. */
  editor: (props: EditorProps) => React.ReactElement;
}

/** The panel side of every editor in OFFICE_EDITORS. */
const OFFICE_EDITOR_VIEWS: Record<OfficeEditorId, OfficeEditorView> = {
  [OfficeEditorId.Word]: {
    loading: 'wordLoading',
    preview: artifact => <DocxPreview artifact={artifact} />,
    editor: ({ artifact, filePath, selectedTextContext }) => (
      <WordPanel key={filePath} filePath={filePath}
        onAddToChat={selectedTextContext?.enabled
          ? text => selectedTextContext.onAddSelectedText(artifactSnippet(artifact, CoworkSelectedTextSource.ArtifactWord, text))
          : undefined} />
    ),
  },
  [OfficeEditorId.Sheet]: {
    loading: 'sheetLoading',
    preview: artifact => <SheetRenderer artifact={artifact} />,
    editor: ({ artifact, filePath, preview, selectedTextContext }) => (
      <SheetFileEditor key={filePath} filePath={filePath} preview={preview}
        onAddToChat={selectedTextContext?.enabled
          ? reference => selectedTextContext.onAddSelectedText(artifactSnippet(artifact, CoworkSelectedTextSource.ArtifactSheet, reference.text, reference.address))
          : undefined} />
    ),
  },
  [OfficeEditorId.Slides]: {
    loading: 'slidesLoading',
    preview: artifact => <PptxPreview artifact={artifact} />,
    editor: ({ artifact, filePath, preview, selectedTextContext }) => (
      <SlidesFileEditor key={filePath} filePath={filePath} preview={preview}
        onAddToChat={selectedTextContext?.enabled
          ? reference => selectedTextContext.onAddSelectedText(artifactSnippet(artifact, CoworkSelectedTextSource.ArtifactSlides, reference.text, slidesReferenceTitle(reference)))
          : undefined} />
    ),
  },
};

/**
 * An Office file in the artifact panel: its live editor where this window has one, otherwise the
 * read-only preview. Null for files no Office editor opens.
 */
export function officeDocumentView(artifact: Artifact, selectedTextContext?: ArtifactSelectedTextContext): React.ReactElement | null {
  const editor = officeEditorForPath(artifact.fileName || artifact.filePath || '');
  if (!editor) return null;
  const view = OFFICE_EDITOR_VIEWS[editor.id];
  if (!artifact.filePath || !officeBridge(editor.id)
    || (editor.id === OfficeEditorId.Word && !window.electron?.artifact?.wordPanel)) return view.preview(artifact);
  return (
    <Suspense fallback={(
      <div className="flex h-full items-center justify-center gap-2.5 p-6 text-sm text-secondary" role="status">
        <span className="size-4 animate-spin rounded-full border-2 border-muted border-t-action" aria-hidden="true" />
        <span>{t(view.loading)}</span>
      </div>
    )}>
      {view.editor({
        artifact,
        filePath: normalizeLocalFilePath(artifact.filePath),
        preview: view.preview({ ...artifact, content: '' }),
        selectedTextContext,
      })}
    </Suspense>
  );
}
