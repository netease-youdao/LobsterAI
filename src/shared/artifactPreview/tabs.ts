export const ArtifactContentView = {
  Preview: 'preview',
  Code: 'code',
} as const;
export type ArtifactContentView = typeof ArtifactContentView[keyof typeof ArtifactContentView];

export const ArtifactSpecialTab = {
  NewTab: 'newTab',
  FileList: 'fileList',
  Browser: 'browser',
  AgentBrowser: 'agentBrowser',
  Subagents: 'subagents',
  UserAttachment: 'userAttachment',
  Terminal: 'terminal',
  SideChat: 'sideChat',
} as const;
export type ArtifactSpecialTab = typeof ArtifactSpecialTab[keyof typeof ArtifactSpecialTab];

export type ArtifactActiveTab = ArtifactContentView;

export interface ArtifactPreviewTab {
  id: string;
  artifactId: string;
  contentView: ArtifactContentView;
  openedAt: number;
}
