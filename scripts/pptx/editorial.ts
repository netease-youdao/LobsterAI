import { Kind, Theme } from '../../src/shared/pptCreation/style';
import type { Box } from './layout';
import { PageRole } from './narrative';
import type { Page, PreparedPlan } from './plan';
import { showGrouping } from './scenes';

type ItemPage = Extract<Page, { items: unknown }>;
type Write = (name: string, pattern: string | undefined, box: Box, sizes: number[], color: string, bold?: boolean) => void;

export function editorial(page: Page, theme: PreparedPlan['theme']) {
  if (!('items' in page) || page.connections) return false;
  if (page.kind === Kind.Compare && page.role === PageRole.Baselines) {
    return page.items.length === 2 && page.items.every(item => item.body?.split('\n').length === 2 && item.body.split('\n').every(s => s.trim()));
  }
  if (page.kind === Kind.Compare) return page.role === PageRole.Question || page.role === PageRole.Answer;
  if (page.kind === Kind.Timeline) return page.role === PageRole.Schedule;
  return page.kind === Kind.Structure && (page.role === PageRole.Request
    || (theme === Theme.Lesson && page.items.length >= 3 && !!page.items[0].body));
}

/** The numbers are shared across question/reveal, including the long-copy fallback. All copy stays editable. */
export function composeEditorial(page: ItemPage, write: Write, start: number, height: number,
  ink: string, accent: string, muted: string, minimum: number, stacked: boolean) {
  const { items, role } = page;
  const count = items.length;
  const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
  const detail = [26, 24, 22, 20, minimum];
  items.forEach(({ title, body, grouping }, i) => {
    const key = '-' + (i + 1), number = String(i + 1).padStart(2, '0');
    const h = height / count, top = start + h * i;
    const pair = role === PageRole.Question || role === PageRole.Answer;
    if (role === PageRole.Baselines && page.kind === Kind.Compare && !stacked) {
      const x = 48 + 450 * i;
      const [figure, explanation] = body!.split('\n');
      write('item' + key, title, box(x, start + 25, 414, 46), [30, 28, 24, 22], ink, true);
      write('value' + key, figure, box(x, start + 74, 414, 122), [66, 60, 52, 44, 36, 30], accent, true);
      write('detail' + key, explanation, box(x, start + 206, 414, height - 206), [30, 28, 24, 22, minimum], ink);
    } else if (pair && !stacked && count === 2) {
      // Keep the same learner, number and reading position on both sides of the page turn.
      const ask = role === PageRole.Question;
      const x = 48 + i * 454;
      write('step' + key, number, box(x, start, 410, 70), [50, 42], accent, true);
      write((ask ? 'choice' : 'item') + key, title, box(x, start + 75, 410, 68), [36, 32, 28, 24, 22], ink, true);
      if (grouping) write('working' + key, showGrouping(grouping), box(x, start + 144, 410, 46), [32, 28, 26, 22, 20], accent, true);
      const y = grouping ? 196 : 148;
      write((ask ? 'detail' : 'explanation') + key, body, box(x, start + y, 410, height - y), detail, ask ? ink : muted);
    } else if (pair) {
      const w = stacked ? 256 : 302;
      write('step' + key, number, box(48, top, 78, h - 6), [48, 38, 32], accent, true);
      write('item' + key, title, box(145, top, w, h - (grouping ? 49 : 6)), [34, 30, 27, 24, 22, 20], ink, true);
      if (grouping) write('working' + key, showGrouping(grouping), box(145, top + h - 49, w, 42), [26, 22, 20, 18], accent, true);
      write('explanation' + key, body, box(167 + w, top, 745 - w, h - 6), detail, muted);
    } else if (page.kind === Kind.Timeline && role === PageRole.Schedule) {
      const w = stacked ? 200 : 292;
      write('item' + key, title, box(48, top, w, h - 4), [36, 32, 28, 26, 24, 22, 20], accent, true);
      write('explanation' + key, body, box(78 + w, top, 834 - w, h - 4), detail, ink);
    } else if (stacked) {
      write('item' + key, title, box(48, top, 284, h - 4), [28, 26, 22, 20], accent, true);
      write('explanation' + key, body, box(358, top, 554, h - 4), detail, ink);
    } else {
      // Give the decision or first rule a separate reading column. Keep next steps and open questions together.
      const lead = role === PageRole.Request ? count - 2 : 1;
      const primary = i < lead, single = primary && lead === 1;
      const x = primary ? 48 : 504, row = height / (primary ? lead : count - lead);
      const y = start + (primary ? i : i - lead) * row;
      const titleH = (single ? 0.46 : 0.42) * row;
      write('item' + key, title, box(x, y, 408, titleH), single ? [50, 44, 38, 30, 24]
        : primary ? [36, 30, 26, 24, 22] : [27, 24, 22, 20], primary ? accent : ink, true);
      write('detail' + key, body, box(x, y + titleH, 408, row - titleH - 6),
        single ? [30, ...detail] : [23, 22, 20, minimum], primary ? ink : muted);
    }
  });
}
