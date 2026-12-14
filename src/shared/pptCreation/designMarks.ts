import { Audience, designs } from './scenarios';
import { Theme } from './style';

export const Mark = { Square: 'rect', Circle: 'ellipse', Triangle: 'triangle', Diamond: 'diamond' } as const;
type Mark = typeof Mark[keyof typeof Mark];
export interface DesignMark {
  shape: Mark;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

// The desktop swatch and the native writer share one 960 × 540 coordinate system.
// Reserve a right-hand column on short openers. Long or illustrated slides keep all available space.
export function designMarks(design: typeof designs[number], phase = 0): DesignMark[] {
  const { role, theme, appearance: p } = design;
  const seed = Object.values(Audience).indexOf(role) + phase;
  const marks: DesignMark[] = [];
  const add = (shape: Mark, color: string, x: number, y: number, w: number, h = w) => marks.push({ shape, color, x, y, w, h });
  if (theme === Theme.Brief) {
    const colors = [p.accent, p.tint, p.highlight];
    for (let i = 0; i < 6; i++) {
      const x = 612 + i * 51, height = 84 + (i * 37 + seed * 27) % 202;
      const color = colors[(i + seed) % colors.length];
      add(Mark.Square, color, x, 418 - height, 40, height);
      add(Mark.Circle, i === seed % 6 ? p.highlight : p.accent, x, 369 - height, 40);
    }
  } else if (theme === Theme.Story) {
    const tones = [p.tint, p.highlight, p.accent, p.highlight, p.tint];
    for (let i = 0; i < 11; i++) {
      const height = Math.round(88 + 293 * (0.5 + Math.sin(i * 0.52 + seed * 0.63) / 2));
      add(Mark.Circle, tones[(i + seed) % tones.length], 614 + i * 28, 268 - height / 2, 24, height);
    }
  } else {
    const shapes = [Mark.Circle, Mark.Square, Mark.Triangle, Mark.Diamond];
    const colors = [p.accent, p.highlight, p.ink, p.accent, p.tint];
    for (let i = 0; i < 9; i++) {
      add(shapes[(i + seed) % 4], colors[(i * 2 + seed) % colors.length], 611 + i % 3 * 104, 117 + Math.floor(i / 3) * 104, 96);
    }
  }
  return marks;
}
