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

export type ArtifactType = typeof ArtifactTypeValue[keyof typeof ArtifactTypeValue];

export const ArtifactPreviewIpc = {
  CreateSession: 'artifact:createPreviewSession',
  CreateOfficeSession: 'artifact:createOfficePreviewSession',
  DestroySession: 'artifact:destroyPreviewSession',
  ClearBrowserCookies: 'artifact:browser:clearCookies',
  ClearBrowserCache: 'artifact:browser:clearCache',
  BrowserWindowOpen: 'artifact:browser:windowOpen',
  SaveBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:save',
  ReadBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:read',
  DeleteBrowserAnnotationAsset: 'artifact:browserAnnotation:asset:delete',
  DeleteBrowserAnnotationBatchAssets: 'artifact:browserAnnotation:asset:deleteBatch',
  WatchFile: 'artifact:watchFile',
  UnwatchFile: 'artifact:unwatchFile',
  FileChanged: 'artifact:file:changed',
} as const;

export type ArtifactPreviewIpc = typeof ArtifactPreviewIpc[keyof typeof ArtifactPreviewIpc];

export const ArtifactBrowserWindowOpenDisposition = {
  Default: 'default',
  ForegroundTab: 'foreground-tab',
  BackgroundTab: 'background-tab',
  NewWindow: 'new-window',
  Other: 'other',
} as const;

export type ArtifactBrowserWindowOpenDisposition =
  typeof ArtifactBrowserWindowOpenDisposition[keyof typeof ArtifactBrowserWindowOpenDisposition];

export interface ArtifactBrowserWindowOpenEvent {
  webContentsId: number;
  url: string;
  disposition: ArtifactBrowserWindowOpenDisposition;
  referrer?: string;
}

export const ArtifactPreviewProtocol = {
  LocalFile: 'localfile',
} as const;

export type ArtifactPreviewProtocol = typeof ArtifactPreviewProtocol[keyof typeof ArtifactPreviewProtocol];

export const ArtifactPreviewHost = {
  LocalFile: 'local',
} as const;

export const ArtifactBrowserPartition = {
  Default: 'persist:lobster-artifact-browser',
} as const;

export type ArtifactBrowserPartition = typeof ArtifactBrowserPartition[keyof typeof ArtifactBrowserPartition];
