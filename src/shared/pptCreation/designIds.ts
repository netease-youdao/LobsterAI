export const Theme = { Brief: 'brief', Story: 'story', Lesson: 'lesson' } as const;
export type Theme = typeof Theme[keyof typeof Theme];

export const Audience = {
  Management: 'management', Product: 'product', Sales: 'sales', Engineering: 'engineering',
  Finance: 'finance', Teaching: 'teaching', Training: 'training', Research: 'research',
  Conference: 'conference', Marketing: 'marketing', Public: 'public', Personal: 'personal',
} as const;
export type Audience = typeof Audience[keyof typeof Audience];

export const designId = (role: Audience, direction: Theme) => role + '.' + direction;
export const designIds = Object.values(Audience).flatMap(role => Object.values(Theme).map(theme => designId(role, theme)));
