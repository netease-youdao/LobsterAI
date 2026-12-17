import { Audience, type DesignPreset, VisualStyle } from './scenarios';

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
export function designMarks(design: DesignPreset, phase = 0): DesignMark[] {
  const { role, style, appearance: p } = design;
  const seed = Object.values(Audience).indexOf(role) + phase;
  const marks: DesignMark[] = [];
  const add = (shape: Mark, color: string, x: number, y: number, w: number, h = w) => marks.push({ shape, color, x, y, w, h });
  if (style === VisualStyle.Professional) {
    add(Mark.Square, p.tint, 618, 422, 288, 4);
    for (let i = 0; i < 5; i++) {
      const x = 626 + i * 56;
      const height = 96 + i * 38 + ((seed + i) % 3) * 14;
      const color = i === 4 ? p.highlight : i % 2 === 0 ? p.accent : p.tint;
      add(Mark.Square, color, x, 418 - height, 38, height);
      add(Mark.Square, i === 4 ? p.tint : p.highlight, x, 408 - height, 38, 6);
    }
  } else if (style === VisualStyle.Creative) {
    const tones = [p.tint, p.highlight, p.accent, p.highlight, p.tint];
    for (let i = 0; i < 9; i++) {
      const height = Math.round(104 + 226 * (0.5 + Math.sin(i * 0.62 + seed * 0.58) / 2));
      add(Mark.Circle, tones[(i + seed) % tones.length], 614 + i * 32, 268 - height / 2, 26, height);
    }
  } else if (style === VisualStyle.Minimal) {
    add(Mark.Square, p.tint, 622, 120, 3, 300);
    add(Mark.Square, p.tint, 654, 120, 246, 300);
    add(Mark.Square, p.accent, 654, 120, 68, 8);
    add(Mark.Circle, p.accent, 838, 356, 34, 34);
  } else {
    const shapes = [Mark.Circle, Mark.Diamond, Mark.Triangle, Mark.Square];
    const colors = [p.accent, p.highlight, p.series[1], p.tint, p.series[2]];
    for (let i = 0; i < 9; i++) {
      add(shapes[(i + seed) % shapes.length], colors[(i * 2 + seed) % colors.length], 616 + (i % 3) * 100, 118 + Math.floor(i / 3) * 102, 84);
    }
  }
  return marks;
}
