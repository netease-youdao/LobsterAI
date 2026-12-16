import { type Contents, type Illustration, layoutOptions, transition } from './layout';
import { type PreparedPlan, Theme } from './plan';

/** Maximise fit and continuity jointly. Up to three fits per slide, nine transitions per page turn.
 * Backtracking lets a dense answer change the layout of its preceding question, never the text or order. */
export function layoutSequence(plan: PreparedPlan, assets: ReadonlyMap<string, Illustration>) {
  const options = plan.pages.map((_, i) => layoutOptions(plan, i, assets));
  const paths: { score: number; previous: number }[][] = [];
  for (const [i, choices] of options.entries()) {
    paths.push(choices.map(({ candidate, score }) => {
      if (!i) return { score, previous: -1 };
      let total = -Infinity, previous = 0;
      for (const [j, last] of paths[i - 1].entries()) {
        const prior = options[i - 1][j].candidate;
        const repeatedRows = plan.theme === Theme.Story && !plan.pages[i - 1].role && !plan.pages[i].role
          && prior.text.some(t => t.name === 'explanation-1') && candidate.text.some(t => t.name === 'explanation-1');
        const next = last.score + score + (repeatedRows ? -22 : transition(prior, candidate, plan.pages[i - 1], plan.pages[i]));
        if (next > total) {
          total = next;
          previous = j;
        }
      }
      return { score: total, previous };
    }));
  }
  const end = paths.at(-1)!;
  let at = end.reduce((best, choice, i) => choice.score > end[best].score ? i : best, 0);
  const frames: Contents[] = [];
  for (let i = options.length - 1; i >= 0; i--) {
    const alternatives = options[i].filter((_, j) => j !== at).map(option => option.candidate.arrangement);
    frames[i] = { ...options[i][at].candidate, alternatives };
    at = paths[i][at].previous;
  }
  return frames;
}
