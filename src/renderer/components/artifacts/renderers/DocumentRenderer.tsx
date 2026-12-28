import React, { useCallback, useEffect, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';
import { openLocalPathWithToast } from '@/utils/localFileActions';

import type { ArtifactSelectedTextContext } from '../artifactSelectedText';
import { getExtension, normalizeLocalFilePath } from './documentFileContent';
import { useRegisterOfficePreviewZoomControls } from './office/common/OfficePreviewActionsContext';
import { officeDocumentView } from './office/officeEditors';
import { SheetRenderer } from './office/sheet/SheetRenderer';
import { PdfReader } from './pdf/PdfReader';

const t = (key: string) => i18nService.t(key);

const NativePdfSubRenderer: React.FC<{ artifact: Artifact; onFallback: () => void }> = ({ artifact, onFallback }) => {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useRegisterOfficePreviewZoomControls(null);

  useEffect(() => {
    if (!artifact.filePath || !window.electron?.artifact?.createPreviewSession) {
      onFallback();
      return;
    }

    let cancelled = false;
    let sessionId: string | null = null;

    const createSession = async () => {
      try {
        setLoading(true);
        const filePath = normalizeLocalFilePath(artifact.filePath!);
        const result = await window.electron?.artifact?.createPreviewSession(filePath);
        if (cancelled) {
          if (result?.success && result.sessionId) {
            void window.electron?.artifact?.destroyPreviewSession(result.sessionId);
          }
          return;
        }

        if (!result?.success || !result.url || !result.sessionId) {
          throw new Error(result?.error || t('artifactDocumentError'));
        }

        sessionId = result.sessionId;
        setPreviewUrl(`${result.url}#toolbar=0&navpanes=0`);
        setLoading(false);
      } catch {
        if (!cancelled) {
          onFallback();
        }
      }
    };

    createSession();

    return () => {
      cancelled = true;
      if (sessionId) {
        void window.electron?.artifact?.destroyPreviewSession(sessionId);
      }
    };
  }, [artifact.contentVersion, artifact.filePath, onFallback]);

  return (
    <div className="relative h-full flex flex-col overflow-hidden bg-[#f5f5f5]">
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center text-muted text-sm">
          {t('artifactDocumentLoading')}
        </div>
      )}
      {previewUrl && (
        <iframe
          src={previewUrl}
          className="w-full h-full border-0"
          title={artifact.title || artifact.fileName || t('artifactDocumentPreviewTitle')}
          onError={onFallback}
        />
      )}
    </div>
  );
};

const PdfSubRenderer: React.FC<{
  artifact: Artifact;
  selectedTextContext?: ArtifactSelectedTextContext;
}> = ({ artifact, selectedTextContext }) => {
  const [useNativePreview, setUseNativePreview] = useState(false);

  useEffect(() => {
    setUseNativePreview(false);
  }, [artifact.contentVersion, artifact.filePath]);

  const handleFallbackToInteractive = useCallback(() => {
    setUseNativePreview(false);
  }, []);

  const handleSwitchNative = useCallback(() => {
    setUseNativePreview(true);
  }, []);

  if (useNativePreview && artifact.filePath && !artifact.content) {
    return (
      <div className="relative flex h-full flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between border-b border-border bg-surface px-3 py-1 text-xs text-muted">
          <span>{t('pdfNativePreviewLabel')}</span>
          <button
            type="button"
            onClick={handleFallbackToInteractive}
            className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-surface-raised"
          >
            {t('pdfSwitchInteractiveReader')}
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <NativePdfSubRenderer artifact={artifact} onFallback={handleFallbackToInteractive} />
        </div>
      </div>
    );
  }

  return (
    <PdfReader
      artifact={artifact}
      selectedTextContext={selectedTextContext}
      onSwitchNativePreview={handleSwitchNative}
    />
  );
};

// --- Fallback Sub-Renderer ---

const FileInfoFallback: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  const ext = getExtension(artifact.fileName || artifact.filePath || '');

  const handleOpenWithApp = useCallback(() => {
    if (artifact.filePath) {
      void openLocalPathWithToast(artifact.filePath);
    }
  }, [artifact.filePath]);

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 p-6">
      <div className="text-5xl">
        {ext === '.pptx' ? '📊' : ext === '.xlsx' ? '📑' : '📄'}
      </div>
      <div className="text-center">
        <div className="text-sm font-medium">{artifact.fileName || artifact.title}</div>
        <div className="text-xs text-muted mt-1">{ext.toUpperCase().slice(1)}</div>
      </div>
      {artifact.filePath && (
        <button
          onClick={handleOpenWithApp}
          className="px-3 py-1.5 text-xs rounded bg-action text-action-foreground hover:bg-action-hover transition-colors mt-2"
        >
          {t('artifactOpenWithApp')}
        </button>
      )}
    </div>
  );
};

// --- Main Document Renderer ---

interface DocumentRendererProps {
  artifact: Artifact;
  /** Takes excerpts for the task chat ("Add to chat"). */
  selectedTextContext?: ArtifactSelectedTextContext;
}

const DocumentRenderer: React.FC<DocumentRendererProps> = ({ artifact, selectedTextContext }) => {
  const office = officeDocumentView(artifact, selectedTextContext);
  if (office) return office;
  switch (getExtension(artifact.fileName || artifact.filePath || '')) {
    case '.xls':
    case '.csv':
    case '.tsv':
      return <SheetRenderer artifact={artifact} />;
    case '.pdf':
      return <PdfSubRenderer artifact={artifact} selectedTextContext={selectedTextContext} />;
    default:
      return <FileInfoFallback artifact={artifact} />;
  }
};

export default DocumentRenderer;
