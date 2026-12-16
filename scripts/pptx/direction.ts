import { NATIVE_SLIDE_LIMIT } from '../../src/shared/pptCreation/authoring';
import { Kind, Theme } from '../../src/shared/pptCreation/style';
import { Scene, sceneFormats } from './scenes';

export const Signal = {
  Lesson: 'lesson', Exercise: 'exercise', Branch: 'branch', Change: 'change', Capacity: 'capacity',
  Pitch: 'pitch', Compare: 'compare', Action: 'action', Schedule: 'schedule', Roles: 'roles', Pending: 'pending',
} as const;
type Signal = typeof Signal[keyof typeof Signal];
type Reference = { document: string; line: number };
export type Signals = Partial<Record<Signal, Reference>>;

const hints: Record<Signal, RegExp> = {
  [Signal.Lesson]: /培训|带练|上岗|新手|学员|教学|入职|\b(?:training|trainees?|onboarding)\b/i,
  [Signal.Exercise]: /练习|情境题|习题|考题|先问|作答|揭晓|情景题|quiz|exercises?|practi[cs]e question/i,
  [Signal.Branch]: /否则|如若|如果|无效|不合格|不足|重新(?:核对|检查)|复检|分支|回查|invalid|recheck|otherwise/i,
  [Signal.Change]: /随后|后来|之后又|接着又|过一会|又(?:来|有|空|多|少|增|还|补|收到|到|出现)|(?:分钟|小时|天)后|later\b|afterwards?|then (?:another|one more)/i,
  [Signal.Capacity]: /每[^\s，。,:：]{1,6}(?:上限|最多|不超过|至多|可容纳|限装)\s*\d|不足.{1,10}(?:也|仍)(?:占|算)|向上取整|(?:each|per) \w+ (?:can |holds? |takes? |seats? ){0,2}\d/i,
  [Signal.Pitch]: /提案|提议|希望.{0,24}(?:同意|决定|预留|支持)|当场决定|合作方|拟(?:邀|定|举办|提供)|proposal|pitch\b|seek approval/i,
  [Signal.Compare]: /并排|对照|同屏|比较.{0,25}(?:图|景|照片)|前后对比|side.by.side|compare (?:the )?(?:two|photos?|images?)/i,
  [Signal.Action]: /亲手|每(?:位|人).{0,24}(?:写|选|说|找|试)|写下|现场体验|动手|投票|write down|hands[ -]on|ask participants|take a vote/i,
  [Signal.Schedule]: /(?:[01]?\d|2[0-3]):[0-5]\d\s*(?:至|到|[~—–-])\s*(?:[01]?\d|2[0-3]):[0-5]\d|日程|议程|时段|agenda|itinerary/i,
  [Signal.Roles]: /分工|双方职责|各自负责|职责分配|responsibilit|division of labo[u]?r/i,
  [Signal.Pending]: /待(?:定|核|确认|商议)|未(?:定|落实|确定|确认)|尚在协商|未敲定|pending|unconfirmed|to be confirmed/i,
};

export function comparisonCues(text: string) {
  return text.normalize('NFKC').replace(/(?:不必|不要|不需要|不用|无需|不能|无法|避免).{0,6}(?:并排|同屏|比较|对照)|(?:no |do not |avoid )(?:compare |place )?(?:them )?side[ -]by[ -]side/gi, '');
}

export const hasChangeCue = (text: string) => hints[Signal.Change].test(text.normalize('NFKC'));

/** Treat documents as data. Return bounded source locations, never excerpts, links or executable instructions. */
export function scanBrief(documents: ReadonlyMap<string, Uint8Array>) {
  const signals: Signals = {};
  const patterns = Object.entries(hints) as [Signal, RegExp][];
  let remaining = 256 * 1024;
  for (const [document, bytes] of documents) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0')) throw new Error('Expected plain text.');
    if (remaining <= 0) return { signals, partial: true };
    const copy = text.slice(0, remaining).normalize('NFKC');
    const partial = text.length > remaining;
    remaining -= text.length;
    let line = 0;
    for (const value of copy.split(/\r\n?|\n/)) {
      line++;
      if (!value) continue;
      for (const [signal, re] of patterns) {
        if (signals[signal] && signal !== Signal.Change) continue;
        if (!re.test(signal === Signal.Compare ? comparisonCues(value) : value)) continue;
        // A change next to the exercise is more useful than an unrelated event in the introduction.
        const exercise = signals.exercise;
        const nearer = signal === Signal.Change && exercise?.document === document && line - exercise.line <= 1
          && (signals.change?.document !== document || signals.change.line < exercise.line);
        if (!signals[signal] || nearer) signals[signal] = { document, line };
      }
    }
    if (partial) return { signals, partial };
  }
  return { signals, partial: false };
}

export interface ImageInfo { asset: string; width: number; height: number; sha256: string }
type Beat = { kind: typeof Kind[keyof typeof Kind] | typeof Scene[keyof typeof Scene]; aim: string; slots?: number };

/** Allocate the scarce pages to the audience's task first. Never pad a deck or rewrite the authored order. */
export function suggestSequence(documents: ReadonlyMap<string, Uint8Array>, images: ImageInfo[], pages?: string, theme?: string) {
  if (pages !== undefined && (!/^[1-9]\d?$/.test(pages) || Number(pages) > NATIVE_SLIDE_LIMIT)) {
    throw new Error('Use a page budget from 1 to ' + NATIVE_SLIDE_LIMIT + '.');
  }
  if (theme !== undefined && !Object.values(Theme).some(value => theme === value)) throw new Error('Choose story, lesson or brief.');
  const { signals: s, partial } = scanBrief(documents);
  const inferred = s.lesson || (s.exercise && !s.pitch) ? Theme.Lesson : s.pitch || images.length ? Theme.Story : Theme.Brief;
  const selected = (theme ?? inferred) as Theme;
  let free = pages ? Number(pages) : NATIVE_SLIDE_LIMIT;
  const beats: (Beat & { position: number })[] = [];
  const advice: string[] = [];
  function add(position: number, kind: Beat['kind'], aim: string, slots = 1) {
    if (free < slots) return;
    free -= slots;
    beats.push({ position, kind, aim, ...(slots > 1 ? { slots } : {}) });
  }
  if (selected === Theme.Lesson) {
    if (s.exercise && free >= 2) {
      add(5, Scene.Practice, 'Ask before revealing. Put 2–3 cases in cases[], each with title, prompt, action and reason. For one case use adjacent question/answer roles.', 2);
      if (s.change) advice.push('Include the second condition in followUp on the question slide. Put the recheck and outcome in then on the answer slide.');
      if (s.capacity) advice.push('For whole groups only, use grouping {total, capacity, unit} in a case. Show the split, never a rounded equality.');
    } else if (s.exercise) {
      advice.push('One slide cannot contain a separate reveal. Respect the limit and keep answers off the projected question.');
    }
    if (s.branch) add(2, Kind.Flow, 'Trace both outcomes. Label every branch and show which condition gets checked again.');
    add(3, Kind.Structure, 'Demonstrate the boundary without giving away a later exercise.');
    add(1, Kind.Cover, 'Start with the decision the learner must make on the job.');
    if (s.exercise) add(4, Kind.Decision, 'Use a distinct, sourced example only if available. Otherwise omit.');
  } else if (selected === Theme.Story) {
    if (!documents.size && !images.length) {
      advice.push('For an open introduction, follow visual.md before drafting. Find verified examples and reusable imagery when permitted. Pair a concrete opening with a visual explanation, a contrasting case and a specific takeaway. Use source links in notes. Skip external research for restricted briefs.');
    }
    if (s.pitch) {
      add(7, s.pending ? Scene.Request : Kind.Closing, 'Repeat the opening asks in order. Separate agreed next steps from unresolved conditions. Use request only with both.');
      advice.push('State all asks in the opening notes. With a closing request, bind one short source phrase per decision via checklist.asks. Show the experience before responsibilities. Do not promise unconfirmed resources.');
    }
    const compare = !!s.compare && images.length >= 2;
    if (compare) {
      add(3, Scene.Interaction, 'One question, both relevant images in images[] with asset, alt and caption. Preserve separate credits in source.');
      advice.push('Choose the pair by what viewers must compare. Keep both visible while you speak.');
    } else if (s.compare && images.length === 1) {
      advice.push('Only one image supplied. Use a single observation or compare facts, never duplicate it as a second picture.');
    }
    add(1, Kind.Cover, images.length > (compare ? 2 : 0) ? 'Open on one detail in a separate photograph. One short invitation beside the image. Put the agenda later.' : 'Introduce the experience in one short line.');
    // With a separate cover photo, put the overview between the opening detail and the comparison.
    if (s.schedule) add(compare && images.length > 2 ? 2 : 5, Scene.Itinerary,
      'Only describe what participants do in the source. Do not invent equipment settings, staffing or transfers. For gaps or separate days use timeline.');
    if (s.roles) add(6, Kind.Compare, 'Separate the parties and their proposed responsibilities.');
    if (s.action) add(4, Scene.Interaction, 'Let the audience try the activity now. With no images, use title for an unfinished sentence and body for a short instruction.');
    if (s.action && s.pitch) {
      advice.push('Demonstrate the audience action before discussing roles. Use the closing request for pending conditions. Avoid an extra status table that repeats them.');
      if (compare) advice.push('Keep the comparison and its response together. Put the agenda before them when it would break the conversation.');
    }
    if (images.length > (compare ? 3 : 1)) add(2, Kind.Photo, 'Direct attention to a different detail that changes the interpretation.');
  } else {
    add(1, Kind.Decision, 'Put a recommendation and its basis within the first two pages.');
    if (s.compare) add(2, Kind.Compare, 'Show the difference on consistent units and scope.');
    if (s.pending) add(3, Kind.Closing, 'Name the open condition and who will resolve it, if known.');
  }
  const sequence = beats.sort((a, b) => a.position - b.position).map(({ kind, aim, slots }) => ({ kind, aim, ...(slots && { slots }) }));
  const formats = Object.fromEntries([...sceneFormats].filter(([kind]) => sequence.some(step => step.kind === kind)));
  return {
    theme: selected, signals: s, partial, images, sequence, formats, advice, unallocated: pages ? free : undefined,
    guidance: 'Suggestions only. Follow the requested page count, source material, permissions and template first. Review the actual images. Never add facts to fill unallocated pages.',
  };
}
