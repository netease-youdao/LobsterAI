import type { PptPreparedFile } from './constants';

export const TemplateScope = { Personal: 'personal', Team: 'team' } as const;
export type TemplateScope = typeof TemplateScope[keyof typeof TemplateScope];
export const TemplateAction = {
  List: 'list', Save: 'save', Read: 'read', Pin: 'pin', Use: 'use', Activate: 'activate', Remove: 'remove',
} as const;
export type TemplateAction = typeof TemplateAction[keyof typeof TemplateAction];

export interface TemplateRevision {
  scope: TemplateScope;
  id: string;
  name: string;
  version: number;
  digest: string;
  pages: number;
  active: boolean;
}
export interface TemplateSnapshot {
  revisions: TemplateRevision[];
  pinned?: string;
  recent?: { id: string; at: number };
  team: boolean;
  canPublish: boolean;
  file?: PptPreparedFile;
}
export interface TemplateRequest {
  action: TemplateAction;
  owner: string;
  project: string;
  scope?: TemplateScope;
  name?: string;
  base64Data?: string;
  id?: string;
}
export type TemplateBridge = (request: TemplateRequest) => Promise<TemplateSnapshot>;
