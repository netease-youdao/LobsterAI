import { Kind, Theme } from '../../src/shared/pptCreation/style';
import type { Page } from './plan';

export const PageRole = {
  Recommendation: 'recommendation', Example: 'example', Question: 'question', Answer: 'answer',
  Request: 'request', Schedule: 'schedule', Baselines: 'baselines', Audience: 'audience',
} as const;

function examples(page: Page) {
  const items = 'items' in page ? page.items.map(item => item.title + ' ' + (item.body ?? ''))
    : [[page.title, 'body' in page && page.body, 'focus' in page && page.focus, 'caption' in page && page.caption].filter(Boolean).join(' ')];
  // Exact repeated quantities in a worked example can disclose the solution.
  // Compare like units, ignoring dates, page numbers, and arithmetic factors without a unit.
  return items.flatMap(text => text.normalize('NFKC').match(/\d+(?:\.\d+)?\s*(?:名|人|件|只|台|桌|辆|箱|张|份|个|本|次|组|排|people|students|items|boxes)/gi) ?? [])
    .map(s => s.replace(/\s/g, '').toLowerCase());
}

/** Enforce the order explicitly selected by the author. No topic inference. */
export function validateOrder(pages: Page[]) {
  if (pages.findIndex(p => p.role === PageRole.Recommendation) > 1) throw new Error('Put the first recommendation on slide 1 or 2.');
  const worked = new Set<string>();
  for (const [i, page] of pages.entries()) {
    if ('items' in page && page.items.some(item => item.grouping) && (page.kind !== Kind.Compare || page.role !== PageRole.Answer)) {
      throw new Error('Use grouping only in a practice answer.');
    }
    if (page.role === PageRole.Example) for (const value of examples(page)) worked.add(value);
    if (page.role === PageRole.Question) {
      if (pages[i + 1]?.role !== PageRole.Answer) throw new Error('Reveal the answer on the next slide.');
      const answer = pages[i + 1];
      if ('items' in page && (!('items' in answer) || page.items.length !== answer.items.length)) {
        throw new Error('Match every exercise with an answer in the same order on the next slide.');
      }
      const repeated = examples(page).find(value => worked.has(value));
      if (repeated) throw new Error('Choose different worked-example quantities before the exercise: ' + repeated);
    }
    if (page.role === PageRole.Answer && pages[i - 1]?.role !== PageRole.Question) throw new Error('Ask before revealing the answer.');
  }
}

/** Restrict arithmetic checks to standalone literal integer divisions in authored answers.
 * Never evaluate formulas or rewrite a user's text. Ignore compound expressions and illustrations of mistakes. */
function checkDivision(value: string, slide: number) {
  for (const sentence of value.normalize('NFKC').split(/[。！？!?；;\n]/)) {
    const line = sentence.replace(/\s/g, '');
    if (/取整|进一法|四舍五入|余数|错误|错例|反例|不成立|误写|不能写|ceil|round|floor/i.test(line)) continue;
    const simple = /(?:^|[:,])(\d{1,7})\p{Script=Han}{0,2}÷(\d{1,7})\p{Script=Han}{0,2}=(\d{1,7})(?!余)\p{Script=Han}{0,2}(?=,|$)/gu;
    for (const [, a, b, result] of line.matchAll(simple)) {
      if (!Number(b) || Number(a) !== Number(b) * Number(result)) {
        throw new Error('Slide ' + slide + ': check division in the answer. Show the exact quotient and explain rounding or split the quantity into groups.');
      }
    }
  }
}

const numerals = new Map([['一', 1], ['两', 2], ['二', 2], ['三', 3], ['四', 4], ['五', 5], ['六', 6]]);

/** Counts in spoken copy can refer to sub-points. Ask the author to review, without blocking publication. */
export function reviewNarrative(pages: Page[], theme: typeof Theme[keyof typeof Theme], format: (s: string) => string) {
  const reminders: string[] = [];
  const count = (s: string) => numerals.get(s) ?? Number(s);
  const opener = pages[0];
  const opening = [opener.title, 'body' in opener && opener.body, opener.notes].filter(Boolean).join('\n').normalize('NFKC');
  for (const [i, page] of pages.entries()) {
    if (page.role === PageRole.Answer) {
      const question = pages[i - 1];
      if ('items' in page) page.items.forEach((item, j) => {
        if (!item.grouping) return;
        const prompt = 'items' in question && question.items[j];
        const total = item.grouping.total;
        const values = prompt && format(prompt.body ?? '').normalize('NFKC')
          .match(/[-+−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|[-+−]?\d+(?:\.\d+)?%?/g);
        if (!values || !values.some(value => Number(value.replaceAll(',', '')) === total)) {
          throw new Error('Show the grouping total as an exact number in the corresponding question prompt.');
        }
      });
      const answer = [page.title, page.notes, page.kicker];
      if ('items' in page) answer.push(...page.items.flatMap(item => [item.title, item.body]));
      if ('body' in page) answer.push(page.body);
      if ('focus' in page) answer.push(page.focus);
      if ('caption' in page) answer.push(page.caption);
      for (const value of answer) if (value) checkDivision(format(value), i + 1);
    }
    if (page.kind !== Kind.Structure) continue;
    if (page.role === PageRole.Request && page.items.length >= 3) {
      const expected = page.items.length - 2;
      const said = /(?:决定|确认|敲定|定下?|拍板)\s*([1-6一二两三四五六])\s*(?:件事|项请求|项决定)/.exec(opening);
      if (said && count(said[1]) !== expected) {
        reminders.push('1:compare the opening request count with slide ' + (i + 1) + ' (' + expected + ' requests).');
      }
    } else if (theme === Theme.Lesson) {
      const said = /(?:这|以下|记住|共有?)\s*([2-6二两三四五六])\s*(?:条|点|项|组(?:要点|规则|步骤))/.exec(format(page.notes ?? '').normalize('NFKC'));
      if (said && count(said[1]) !== page.items.length) {
        reminders.push((i + 1) + ':check the spoken count against ' + page.items.length + ' visible groups.');
      }
    }
  }
  return reminders;
}

/** Neighbouring cells give every arrow a clear lane, including backward paths.
 * Node numbers follow the supplied order, not the visual coordinates. */
export function validateFlow(page: Extract<Page, { kind: typeof Kind.Flow }>) {
  const { nodes, connections } = page;
  const cells = new Set(nodes.map(n => n.row + '/' + n.col));
  if (cells.size !== nodes.length) throw new Error('Two flow nodes occupy the same cell.');
  const lanes = new Set<string>();
  for (const { from, to } of connections) {
    const a = nodes[from - 1], b = nodes[to - 1];
    const lane = [from, to].sort().join('/');
    if (!a || !b || Math.abs(a.row - b.row) + Math.abs(a.col - b.col) !== 1 || lanes.has(lane)) {
      throw new Error('Use one directed link between adjacent cells. Give a return path its own lane.');
    }
    lanes.add(lane);
  }
  const reachable = new Set([1]);
  for (let pass = 0; pass < nodes.length; pass++) {
    for (const { from, to } of connections) if (reachable.has(from)) reachable.add(to);
  }
  if (reachable.size !== nodes.length) throw new Error('A flow node cannot be reached from node 1.');
  for (const n of reachable) {
    const paths = connections.filter(link => link.from === n);
    if (paths.length > 1 && new Set(paths.map(p => p.when?.normalize('NFKC').replace(/\s/g, '')).filter(Boolean)).size !== paths.length) {
      throw new Error('Label each branch from node ' + n + ' with a distinct condition.');
    }
  }
}

/** Only an edge back to a live ancestor is a return. A merge, or a left-pointing arrow, need not close a loop. */
export function returnEdges(links: ReadonlyArray<{ from: number; to: number }>) {
  const active = new Set<number>(), visited = new Set<number>(), returns = new Set<number>();
  function visit(node: number) {
    active.add(node);
    visited.add(node);
    links.forEach(({ from, to }, i) => {
      if (from !== node) return;
      if (active.has(to)) returns.add(i);
      else if (!visited.has(to)) visit(to);
    });
    active.delete(node);
  }
  visit(1);
  return returns;
}
