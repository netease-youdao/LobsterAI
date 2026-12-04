import { SkinProtocol } from '../skin/constants';

export const CompanionPortrait = {
  KitId: 'ai-companion-portraits',
  Bundle: 'builtin://ai-companion-portraits',
  Host: 'companion-portrait',
  IdPrefix: 'portrait-',
  AnimatedIdPrefix: 'portrait-animated-',
  Manifest: 'pet.json',
  Atlas: 'spritesheet.png',
  NativeAlphaModel: 'doubao-seedream-5-5-261028',
  AnalyticsId: 'custom',
} as const;

export interface CompanionPortraitSummary {
  id: string;
  name: string;
}

export function isCompanionPortraitId(id: unknown): id is string {
  return typeof id === 'string' && /^portrait-(?:animated-)?[a-f0-9]{64}$/.test(id);
}

export function isAnimatedCompanionPortrait(id: string): boolean {
  return isCompanionPortraitId(id) && id.startsWith(CompanionPortrait.AnimatedIdPrefix);
}

export function companionPortraitUrl(id: string): string {
  if (!isCompanionPortraitId(id)) throw new TypeError('Invalid companion portrait ID');
  return `${SkinProtocol.Scheme}://${CompanionPortrait.Host}/${id}`;
}
