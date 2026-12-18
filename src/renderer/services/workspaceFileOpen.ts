import { CODE_EXTENSION_TO_LANGUAGE, isWorkspaceEnvFileName, KNOWN_BINARY_EXTENSIONS, KNOWN_TEXT_FILENAMES } from '../../shared/artifactPreview/textFormats';
import { type Artifact, type ArtifactType, ArtifactTypeValue } from '../types/artifact';
import { loadDetectedFileArtifact } from './artifactDetection';
import {
  getArtifactTypeFromExtension,
  normalizeFilePathForDedup,
  toAbsoluteArtifactPath,
} from './artifactParser';

export const WorkspaceFileOpenTargetKind = {
  Existing: 'existing',
  Load: 'load',
  ProbeText: 'probe-text',
  System: 'system',
} as const;

export type WorkspaceFileOpenTargetKind =
  typeof WorkspaceFileOpenTargetKind[keyof typeof WorkspaceFileOpenTargetKind];

export type WorkspaceFileOpenTarget =
  | { kind: typeof WorkspaceFileOpenTargetKind.Existing; artifact: Artifact }
  | { kind: typeof WorkspaceFileOpenTargetKind.Load; artifact: Artifact }
  | { kind: typeof WorkspaceFileOpenTargetKind.ProbeText; artifact: Artifact }
  | { kind: typeof WorkspaceFileOpenTargetKind.System; filePath: string };

const LINKED_FILE_ARTIFACT_ID_PREFIX = 'artifact-linked-file-';

const EXTRA_IMAGE_EXTENSIONS = new Set(['.ico', '.tif', '.tiff']);

const EXTRA_MARKDOWN_EXTENSIONS = new Set(['.markdown']);

const EXTRA_TEXT_EXTENSIONS = new Set(['.srt', '.vtt']);

function getPathBaseName(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const lastSeparator = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return lastSeparator >= 0 ? normalized.slice(lastSeparator + 1) : normalized;
}

function getLowerExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return '';
  return fileName.slice(dotIndex).toLowerCase();
}

export function isLikelyBinaryText(sample: string): boolean {
  const checkLength = Math.min(sample.length, 8192);
  for (let index = 0; index < checkLength; index += 1) {
    if (sample.charCodeAt(index) === 0) return true;
  }
  return false;
}

export function inferWorkspaceFileArtifactKind(
  fileName: string,
): { type: ArtifactType; language?: string } | 'binary' | 'probe' {
  const lowerName = fileName.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KNOWN_TEXT_FILENAMES, lowerName)) {
    return KNOWN_TEXT_FILENAMES[lowerName];
  }
  if (isWorkspaceEnvFileName(lowerName)) {
    return { type: ArtifactTypeValue.Code, language: 'shell' };
  }

  const ext = getLowerExtension(fileName);
  if (!ext) return 'probe';
  if (KNOWN_BINARY_EXTENSIONS.has(ext)) return 'binary';
  if (EXTRA_IMAGE_EXTENSIONS.has(ext)) return { type: ArtifactTypeValue.Image };
  if (EXTRA_MARKDOWN_EXTENSIONS.has(ext)) return { type: ArtifactTypeValue.Markdown };
  if (EXTRA_TEXT_EXTENSIONS.has(ext)) return { type: ArtifactTypeValue.Text };

  const codeLanguage = CODE_EXTENSION_TO_LANGUAGE[ext];
  if (codeLanguage) {
    return { type: ArtifactTypeValue.Code, language: codeLanguage };
  }

  const builtInType = getArtifactTypeFromExtension(ext);
  if (builtInType) {
    return { type: builtInType };
  }

  return 'probe';
}

/**
 * Resolves a file clicked in the Workspace Files browser (or local file picker)
 * into an existing session artifact, an in-app preview artifact (including
 * source code and config files), a text probe, or a system-open fallback.
 */
export function resolveWorkspaceFileOpenTarget(
  filePath: string,
  sessionArtifacts: Artifact[],
  context: { sessionId: string; cwd?: string },
): WorkspaceFileOpenTarget | null {
  const trimmed = filePath.trim();
  if (!trimmed || /[\\/]+$/.test(trimmed)) return null;

  const absolutePath = toAbsoluteArtifactPath(trimmed, context.cwd);
  const fileName = getPathBaseName(absolutePath);
  if (!fileName) return null;

  const pathKey = normalizeFilePathForDedup(absolutePath);
  const existing = sessionArtifacts.find(artifact =>
    artifact.filePath && normalizeFilePathForDedup(artifact.filePath) === pathKey,
  );
  if (existing) {
    return { kind: WorkspaceFileOpenTargetKind.Existing, artifact: existing };
  }

  const inferred = inferWorkspaceFileArtifactKind(fileName);
  if (inferred === 'binary') {
    return { kind: WorkspaceFileOpenTargetKind.System, filePath: absolutePath };
  }

  const baseArtifact: Artifact = {
    id: `${LINKED_FILE_ARTIFACT_ID_PREFIX}${pathKey}`,
    messageId: '',
    sessionId: context.sessionId,
    type: inferred === 'probe' ? ArtifactTypeValue.Code : inferred.type,
    language: inferred === 'probe' ? 'text' : inferred.language,
    title: fileName,
    content: '',
    fileName,
    filePath: absolutePath,
    source: 'file',
    createdAt: Date.now(),
  };

  if (inferred === 'probe') {
    return { kind: WorkspaceFileOpenTargetKind.ProbeText, artifact: baseArtifact };
  }

  return { kind: WorkspaceFileOpenTargetKind.Load, artifact: baseArtifact };
}

export async function loadWorkspaceFileArtifact(
  target: Extract<WorkspaceFileOpenTarget, { kind: typeof WorkspaceFileOpenTargetKind.Load | typeof WorkspaceFileOpenTargetKind.ProbeText }>,
  cwd?: string,
): Promise<Artifact | null> {
  const filePath = target.artifact.filePath;
  if (!filePath) return null;

  const stat = await window.electron?.dialog?.statFile(filePath);
  if (!stat?.success || !stat.isFile) return null;

  if (target.kind === WorkspaceFileOpenTargetKind.ProbeText) {
    const readResult = await window.electron?.dialog?.readTextFile?.(filePath);
    if (!readResult?.success || typeof readResult.content !== 'string') return null;
    if (isLikelyBinaryText(readResult.content)) return null;
    return {
      ...target.artifact,
      content: readResult.truncated ? '' : readResult.content,
      contentVersion: stat.mtimeMs ?? Date.now(),
    };
  }

  if (target.artifact.type === ArtifactTypeValue.Code) {
    return {
      ...target.artifact,
      content: '',
      contentVersion: stat.mtimeMs ?? Date.now(),
    };
  }

  if (target.artifact.type === ArtifactTypeValue.Text) {
    const readResult = await window.electron?.dialog?.readTextFile?.(filePath);
    if (readResult?.success && typeof readResult.content === 'string') {
      return {
        ...target.artifact,
        content: readResult.content,
        contentVersion: stat.mtimeMs ?? Date.now(),
      };
    }
  }

  return loadDetectedFileArtifact(target.artifact, cwd, stat);
}
