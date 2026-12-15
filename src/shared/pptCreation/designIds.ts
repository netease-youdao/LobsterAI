export const Theme = { Brief: 'brief', Story: 'story', Lesson: 'lesson' } as const;
export type Theme = typeof Theme[keyof typeof Theme];

export const VisualStyle = {
  Professional: 'professional',
  Creative: 'creative',
  Minimal: 'minimal',
  Playful: 'playful',
} as const;
export type VisualStyle = typeof VisualStyle[keyof typeof VisualStyle];

export const Audience = {
  Management: 'management', Product: 'product', Sales: 'sales', Engineering: 'engineering',
  Finance: 'finance', Teaching: 'teaching', Training: 'training', Research: 'research',
  Conference: 'conference', Marketing: 'marketing', Public: 'public', Personal: 'personal',
} as const;
export type Audience = typeof Audience[keyof typeof Audience];

export const designId = (role: Audience, style: VisualStyle | Theme) => role + '.' + style;
export const styleDesignIds = Object.values(Audience).flatMap(role => Object.values(VisualStyle).map(style => designId(role, style)));
export const legacyDesignIds = Object.values(Audience).flatMap(role => Object.values(Theme).map(theme => designId(role, theme)));
export const designIds = [...styleDesignIds, ...legacyDesignIds];
