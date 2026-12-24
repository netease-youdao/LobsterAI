import type { WorkspaceChangesSummary } from '../../shared/artifactPreview/workspace';
import type { ShareDeploymentProjectCandidate } from '../../shared/shareDeployment/constants';

/** UI state for the home panel has no corresponding Cowork session. */
export const CoworkArtifactScope = {
  Home: '__home__',
} as const;
export type CoworkArtifactScope = typeof CoworkArtifactScope[keyof typeof CoworkArtifactScope];

export const ArtifactTypeValue = {
  Html: 'html',
  Svg: 'svg',
  Image: 'image',
  Video: 'video',
  Mermaid: 'mermaid',
  Code: 'code',
  Markdown: 'markdown',
  Text: 'text',
  Document: 'document',
  LocalService: 'local-service',
} as const;

export type ArtifactSource = 'inline' | 'tool' | 'file';
export type ArtifactType = typeof ArtifactTypeValue[keyof typeof ArtifactTypeValue];

export const ArtifactMediaOriginType = {
  GeneratedVideo: 'generated_video',
} as const;

export interface GeneratedVideoArtifactOrigin {
  type: typeof ArtifactMediaOriginType.GeneratedVideo;
  taskId: string;
  outputIndex: number;
}

export interface LocalServiceArtifactMetadata {
  url: string;
  origin: string;
  projectDirectory?: string;
  projectCandidates?: ShareDeploymentProjectCandidate[];
}

export const PREVIEWABLE_ARTIFACT_TYPES = new Set<ArtifactType>([
  ArtifactTypeValue.Html,
  ArtifactTypeValue.Svg,
  ArtifactTypeValue.Mermaid,
  ArtifactTypeValue.Image,
  ArtifactTypeValue.Video,
  ArtifactTypeValue.Markdown,
  ArtifactTypeValue.Text,
  ArtifactTypeValue.Document,
  ArtifactTypeValue.LocalService,
]);

export interface Artifact {
  id: string;
  messageId: string;
  sessionId: string;
  type: ArtifactType;
  title: string;
  content: string;
  language?: string;
  fileName?: string;
  filePath?: string;
  url?: string;
  localService?: LocalServiceArtifactMetadata;
  contentVersion?: number;
  workspaceChanges?: WorkspaceChangesSummary;
  remoteUrl?: string;
  mediaOrigin?: GeneratedVideoArtifactOrigin;
  legacyGeneratedVideoCandidate?: boolean;
  source?: ArtifactSource;
  explicitDelivery?: true;
  createdAt: number;
}

export function isConversationPreview(artifact: Artifact): boolean {
  return PREVIEWABLE_ARTIFACT_TYPES.has(artifact.type) || (artifact.type === 'code' && artifact.explicitDelivery === true);
}

export interface ArtifactMarker {
  type: ArtifactType;
  title: string;
  content: string;
  language?: string;
  fullMatch: string;
}
