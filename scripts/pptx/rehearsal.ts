import { PptDelivery } from '../../src/shared/pptCreation/authoring';
import { Kind, Theme } from '../../src/shared/pptCreation/style';
import { comparisonCues, hasChangeCue, scanBrief } from './direction';
import { PageRole } from './narrative';
import type { Page, Plan } from './plan';

const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
const divisionOfWork = /分工|职责|各自负责|谁来做|谁负责|responsibilit|who does what/i;
const response = /(?:请|试着|现在|轮到|自己|你|您).{0,12}(?:选|试|回答|投票|说|填|写)|[“「].{0,18}(?:…|_{2})|your turn|try it|write (?:a|one|your)|vote now/i;

export function asksForPair(notes: string) {
  const cue = comparisonCues(notes);
  return /并排(?:看|对照|比较)|两张.{0,5}(?:放在一起|同屏)|(?:看|比较)左图.{0,30}右图|side[ -]by[ -]side/i.test(cue);
}

function visible(page: Page) {
  const fields = new Map<string, string>();
  fields.set('title', page.title);
  if (page.kicker) fields.set('kicker', page.kicker);
  if ('body' in page && page.body) fields.set('body', page.body);
  if ('items' in page) page.items.forEach((item, i) => {
    fields.set('item ' + (i + 1), [item.title, item.body].filter(Boolean).join('\n'));
  });
  if ('rows' in page) page.rows.forEach((row, i) => fields.set('row ' + (i + 1), row.join('\n')));
  if ('focus' in page && page.focus) fields.set('focus', page.focus);
  if ('caption' in page && page.caption) fields.set('caption', page.caption);
  if ('alongside' in page && page.alongside?.caption) fields.set('second caption', page.alongside.caption);
  return fields;
}

// Operational changes and transfers can quietly create a new obligation, even in speaker notes.
// These are review cues. A paraphrase, suggestion or direction for the audience may be valid.
const operations = [
  /(?:关掉|关闭|开启|调[亮暗高低快慢]|更换|移除|撤下|搬运|拆除|切换|停用|启用|加开|安装|拆装).{0,10}/,
  /(?:交给|交由|上交|发放|回收|带走|转交|收取|签署|安排(?:入|进|人员|车辆|接送)).{0,10}/,
  /(?:无需|不必|不用|不需要|免于|免除)(?:再|额外|另外)?(?:开|提供|安排|签|承担|支付|投入|增|派|雇|调|排|加|购|办理|申请).{0,10}/,
  /\b(?:hand (?:in|out|over)|turn (?:on|off)|distribute|take home|install|dismantle|no additional|no need to)\b.{0,18}/i,
];

function unsupported(copy: string, sources: string[]) {
  for (const line of copy.split(/(?<=[。！？!?])|\n/u)) {
    if (/[?？]\s*$/u.test(line) || /(?:建议|不妨|提议|待商议|能否|是否可以|可否|we propose|could we|consider )/i.test(line)) continue;
    for (const clause of line.split(/[,，、；;：:]/)) {
      const duty = /(?:只需|必须|负责(?!哪|什么|人|谁|的)|须承担|需安排|will provide |must provide |responsible for )(.{2,24})/i.exec(clause)?.[1];
      for (const phrase of [duty, ...operations.map(re => re.exec(clause)?.[0])]) {
        if (!phrase) continue;
        const fragment = compact(phrase);
        if (fragment.length >= 2 && !sources.some(source => source.includes(fragment))) return true;
      }
    }
  }
  return false;
}

type Add = (i: number, advice: string) => void;
const photo = (p: Page) => 'image' in p && Boolean(p.image);
const isPair = (p: Page) => 'alongside' in p && Boolean(p.alongside);

// A schedule of work or a count of people can sound like a fact even when it is just scene setting.
function reviewSpokenContext(plan: Pick<Plan, 'brief' | 'theme' | 'pages'>, notes: string[], sources: string[], add: Add) {
  if (!sources.length) return;
  const backed = (phrase: string) => sources.some(source => source.includes(compact(phrase)));
  for (const [i, p] of plan.pages.entries()) {
    const copy = notes[i].normalize('NFKC');
    if (p.role === PageRole.Request || i === 0) {
      const people = /(?:请|在座的?|到场的?)\s*((?:[两二三四五六七八九十]|\d{1,3})\s*位)/.exec(copy)?.[1];
      if (people && !backed(people) && !compact(plan.brief?.audience ?? '').includes(compact(people))) {
        add(i, 'Check the audience count in the notes. A count of requests does not tell you how many people are deciding.');
      }
    }
    if (plan.theme === Theme.Lesson) {
      const frequency = /(?:每[天日周月年班]|[日周月年人]均)[^。！？，、\n]{0,8}?(?:\d+|[零一二两三四五六七八九十百千万]+|好几|数)(?:名|位|人|单|次|辆|组|箱|份|批|件|个)/.exec(copy)?.[0];
      if (frequency && !backed(frequency)) add(i, 'Verify the workload or frequency in the notes. Omit unsourced background quantities.');
    }
  }
}

function pitchReview(plan: Pick<Plan, 'pages' | 'checklist'>, action: { document: string; line: number } | undefined, add: Add) {
  const { pages, checklist } = plan;
  const firstExperience = pages.findIndex((p, i) => i > 0 && (photo(p) || p.role === PageRole.Audience));
  const duties = pages.findIndex(p => divisionOfWork.test([p.title, p.kicker].join(' ')));
  if (duties > 0 && firstExperience > duties) {
    add(duties, 'Responsibilities precede the experience on slide ' + (firstExperience + 1)
      + '. If the order is flexible, show what the audience will do first.');
  }
  const cover = pages[0];
  if (photo(cover) && cover.kind === Kind.Cover && compact(cover.body ?? '').length > 46 && /\p{Script=Han}/u.test(cover.body ?? '')) {
    add(0, 'The cover is explaining the agenda. Try one short invitation beside the photograph. Move details to the schedule or notes.');
  }
  const pair = pages.findIndex(isPair);
  if (!action || pair < 0 || pages.length < 5) return;
  const turn = pages.findIndex(p => !('items' in p || 'rows' in p) &&
    ((p.role === PageRole.Audience && !photo(p)) || response.test([p.title, 'body' in p && p.body].join(' '))));
  if (turn >= 0) {
    const p = pages[turn];
    const refersBack = /刚才|上一页|刚刚|前一页|previous slide|just saw/i.test([p.title, 'body' in p && p.body, p.notes].join(' '));
    const agenda = pages.findIndex((page, i) => i > pair && i < turn && page.role === PageRole.Schedule);
    if (refersBack && agenda > pair) {
      add(turn, 'The prompt refers back to the pictures on slide ' + (pair + 1) + ' across an intervening agenda. '
        + 'If order is flexible, move the agenda on slide ' + (agenda + 1) + ' before the comparison so the response follows it immediately.');
    }
    return;
  }
  const duplicate = pages.findIndex(p => p.kind === Kind.Table && (checklist?.pending ?? []).filter(phrase =>
    p.rows.some(row => row.some(cell => cell.includes(phrase)))).length >= 2);
  const reuse = duplicate >= 0 && pages.at(-1)?.role === PageRole.Request
    ? 'Consider replacing repeated pending details on slide ' + (duplicate + 1) + ' with an interaction after the comparison. Keep all unique facts and the closing request.'
    : 'Invite a short response on the comparison or an adjacent slide.';
  add(pair, 'Try the audience action in ' + action.document + ' line ' + action.line + ' aloud. ' + reuse + ' Keep the requested page count.');
}

/** These are author-facing prompts for judgment, not proof that a passage is true or false. */
export function rehearse(plan: Pick<Plan, 'mode' | 'theme' | 'pages' | 'checklist' | 'brief'>,
  docs: ReadonlyMap<string, Uint8Array>, format: (s: string) => string) {
  if (plan.mode !== PptDelivery.Talk) return [];
  const { pages } = plan;
  const notes = pages.map(p => format(p.notes ?? ''));
  const { signals, partial } = scanBrief(docs);
  const findings: string[] = [];
  const add: Add = (i, advice) => findings.push((i + 1) + ':' + advice);
  const images = pages.filter(photo);
  const isPitch = pages.some(p => p.role === PageRole.Request) || (plan.theme === Theme.Story && !!signals.pitch);
  if (signals.compare && images.length > 1 && !images.some(isPair) && !notes.some(asksForPair)) {
    const ref = signals.compare;
    add(pages.findIndex(photo), 'Check the visual comparison in ' + ref.document + ' line ' + ref.line
      + '. For simultaneous viewing use one interaction with two images. Keep the requested order and page count.');
  }
  if (isPitch) pitchReview(plan, signals.action, add);
  const sources = (isPitch || plan.theme === Theme.Lesson) && !partial
    ? [...docs.values()].map(bytes => compact(new TextDecoder().decode(bytes))) : [];
  reviewSpokenContext(plan, notes, sources, add);
  for (const [i, page] of pages.entries()) {
    const fields = [...visible(page)].map(([where, value]) => ({ where, value: format(value) }));
    const spoken = compact(notes[i]);
    if (spoken.length >= 14 && fields.some(({ value }) => compact(value) === spoken
      || value.split('\n').some(line => compact(line) === spoken))) {
      add(i, 'The notes repeat projected text. Give one observation, reason or question the audience can answer.');
    }
    if (isPitch && sources.length) {
      const review = fields.filter(({ value }) => unsupported(value, sources)).map(({ where }) => where);
      if (unsupported(notes[i], sources)) review.push('notes');
      if (review.length) add(i, 'Check any assigned duties or operations in ' + review.slice(0, 5).join(', ')
        + ' against the source. Remove unsupported commitments or mark them as proposals.');
    }
    if (page.role === PageRole.Question && 'items' in page) {
      const answer = pages[i + 1];
      const changed = signals.change;
      const prompts = page.items.map(item => format(item.body ?? ''));
      const followUp = (text: string) => text.includes('\n') || hasChangeCue(text);
      const matching = answer && 'items' in answer && answer.items.findIndex((item, j) =>
        hasChangeCue(format(item.body ?? '')) && !followUp(prompts[j] ?? ''));
      const hint = changed && signals.exercise?.document === changed.document && Math.abs(changed.line - signals.exercise.line) <= 1;
      if (typeof matching === 'number' && matching >= 0) {
        add(i, 'Case ' + (matching + 1) + ' introduces a change only in the answer. Put that condition in followUp and the response in then.');
      } else if (hint && !prompts.some(followUp)) {
        add(i, 'Review the change in ' + changed.document + ' line ' + changed.line + '. Show both conditions in the question, with the response on the next slide.');
      }
    }
  }
  return findings.slice(0, 8);
}
