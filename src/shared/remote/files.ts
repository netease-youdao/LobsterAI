import { isWorkspaceEnvFileName, KNOWN_BINARY_EXTENSIONS, KNOWN_TEXT_FILENAMES } from '../artifactPreview/textFormats';
import { getLibraryArtifactTypeForExtension, type LibraryArtifactType } from '../library/constants';

/** File bodies use authenticated HTTP; these capabilities never imply public URLs. */
export const RemoteFileCapability = { Sync: 'file_sync_v1', Versions: 'artifact_versions_v1' } as const;
export const RemoteFileState = { Pending: 'pending', Blocked: 'blocked', Failed: 'failed', Ready: 'ready' } as const;
export const RemoteFileReason = {
  Type: 'FILE_TYPE_NOT_ALLOWED', Size: 'FILE_TOO_LARGE', Source: 'FILE_SOURCE_CHANGED', Access: 'FILE_ACCESS_DENIED',
  Final: 'FINAL_SNAPSHOT_UNAVAILABLE', Policy: 'FILE_POLICY_CHANGED', Transfer: 'FILE_TRANSFER_BUSY',
} as const;
export interface RemoteFilePolicy {
  policyVersion: string;
  artifactPreview?: {
    version: string;
    compatiblePreview?: boolean; previewOnly?: boolean;
    types: Array<{ previewKind: LibraryArtifactType; extensions: string[]; maxFileBytes: string }>;
    codeFileNames?: string[]; codeFileNamePrefixes?: string[];
    utf8TextFallback?: { previewKind: 'text'; maxFileBytes: string; excludedExtensions: string[] };
  };
  features: { inputUpload: boolean; desktopInputSync: boolean; artifactPublish: boolean; artifactDownload: boolean; htmlPreviewBundle?: boolean };
  types: Array<{ category: string; extensions: string[]; maxFileBytes: string; inputAllowed: boolean; artifactAutoSync: boolean }>;
  limits: { partBytes: string; maxInputCount: number; maxInputBytes: string; maxImageBytes: string;
    maxTaskArtifactCount: number; maxTaskArtifactBytes: string };
}
export interface RemoteArtifactManifest {
  artifactId: string; sessionId: string; name: string; revision: string; availability: string;
  latestVersion: string; lastCaptureSequence: string; pendingArtifactVersion: string | null;
  latest: { originalAvailable?: boolean; previewOnly?: { originalName: string; originalSha256: string }; previewBundle?: { sizeBytes: string; sha256: string }; compatiblePreview?: { sizeBytes: string; sha256: string; mimeType?: string };
    artifactVersion: string; assetId: string; assetVersion: string; fileName?: string; previewKind?: LibraryArtifactType; mimeType: string; sizeBytes: string; sha256: string } | null;
}
export function remoteFileLocalLimit(fileName: string, output: boolean): number | null {
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const groups: Array<[string, number]> = [
    ['md txt csv json yaml yml xml js jsx ts tsx py java c cpp h hpp go rs sh sql css' + (output ? ' html htm' : ''), 5],
    ['png jpg jpeg webp gif', 10], ['pdf docx xlsx pptx', 30],
    ...(!output ? [['mp3 wav m4a', 20], ['mp4 mov webm', 50]] as Array<[string, number]> : []),
  ];
  const limit = groups.find(([extensions]) => extensions.split(' ').includes(extension));
  return limit ? limit[1] * 1024 * 1024 : null;
}
export const REMOTE_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
export const REMOTE_DIRECTORY_MIME_TYPE = 'inode/directory';

function outputExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** Unknown names are candidates only for the negotiated UTF-8 check on the captured bytes. */
export function isRemotePreviewCandidate(name: string): boolean {
  const extension = outputExtension(name);
  return !KNOWN_BINARY_EXTENSIONS.has(extension) && !['.ico', '.tif', '.tiff'].includes(extension);
}

export function negotiatedArtifactRule(policy: RemoteFilePolicy, name: string): { previewKind: LibraryArtifactType; maxFileBytes: string } | null {
  const rules = policy.artifactPreview;
  if (rules?.version !== '1' || !Array.isArray(rules.types) || !isRemotePreviewCandidate(name)) return null;
  const extension = outputExtension(name);
  const env = isWorkspaceEnvFileName(name);
  if (env && (!Array.isArray(rules.codeFileNamePrefixes) || !rules.codeFileNamePrefixes.includes('.env.'))) return null;
  const kind = env ? null : getLibraryArtifactTypeForExtension(extension);
  if (kind) {
    return rules.types.find(rule => rule.previewKind === kind && Array.isArray(rule.extensions) && rule.extensions.includes(extension.slice(1))) || null;
  }
  const fallback = rules.utf8TextFallback;
  if (fallback?.previewKind !== 'text' || !Array.isArray(fallback.excludedExtensions)
    || fallback.excludedExtensions.includes(extension.slice(1))) return null;
  const lowerName = name.toLowerCase();
  if (env || Object.prototype.hasOwnProperty.call(KNOWN_TEXT_FILENAMES, lowerName) && KNOWN_TEXT_FILENAMES[lowerName].type === 'code'
    && Array.isArray(rules.codeFileNames) && rules.codeFileNames.includes(lowerName)) {
    return { ...fallback, previewKind: 'code' };
  }
  return fallback;
}

export function previewRequiresUtf8(kind: LibraryArtifactType | undefined, fileName: string): boolean {
  return kind !== undefined && (['text', 'code', 'markdown', 'mermaid', 'svg', 'html'].includes(kind)
    || ['.csv', '.tsv'].includes(outputExtension(fileName)));
}

export function remoteFileRule(policy: RemoteFilePolicy, fileName: string, sizeBytes: string, output: boolean): string | null {
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  // The server list may tighten local policy; unknown categories/formats stay denied.
  const negotiated = output && policy.artifactPreview?.version === '1';
  if (output && !negotiated && isWorkspaceEnvFileName(fileName)) return RemoteFileReason.Type;
  const localLimit = negotiated ? REMOTE_ARTIFACT_MAX_BYTES : remoteFileLocalLimit(fileName, output);
  const rule = negotiated ? negotiatedArtifactRule(policy, fileName) : policy.types.find(item => item.extensions.includes(extension) && (output ? item.artifactAutoSync : item.inputAllowed));
  if (!localLimit || !rule) return RemoteFileReason.Type;
  if (!/^\d+$/u.test(sizeBytes) || !/^\d+$/u.test(rule.maxFileBytes) || BigInt(sizeBytes) < 1n
    || BigInt(sizeBytes) > BigInt(rule.maxFileBytes) || BigInt(sizeBytes) > BigInt(localLimit)) return RemoteFileReason.Size;
  return null;
}
