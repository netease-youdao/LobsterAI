import { z } from 'zod';

import { validMetricKey } from '../../src/shared/pptCreation/metrics';
import { Kind } from '../../src/shared/pptCreation/style';
import { PageRole } from './narrative';

export const Scene = { Practice: 'practice', Itinerary: 'itinerary', Request: 'request', Interaction: 'interaction' } as const;
const phrase = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[\u0000-\u001f{}]/.test(s) && s.isWellFormed());
const common = {
  id: z.string().refine(validMetricKey).optional(), title: phrase(64), kicker: phrase(64).optional(),
  notes: phrase(560), source: phrase(96).optional(),
};
const item = z.strictObject({ title: phrase(24), body: phrase(90) });
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const positive = z.int().positive().max(9999);
export const grouping = z.strictObject({
  total: positive, capacity: positive, unit: phrase(12).refine(s => /^[\p{L}]+$/u.test(s)),
});

/** Keep the remainder visible. The arrow means groups needed, never equality between unlike units. */
export function showGrouping({ total, capacity, unit }: z.infer<typeof grouping>) {
  const full = Math.floor(total / capacity), tail = total % capacity;
  const parts = full <= 3 ? Array<string>(full).fill(String(capacity)) : [capacity + ' × ' + full];
  if (tail) parts.push(String(tail));
  return parts.join(' + ') + ' → ' + Math.ceil(total / capacity) + ' ' + unit;
}

const example = z.strictObject({
  title: phrase(26), prompt: phrase(108), followUp: phrase(80).optional(),
  action: phrase(28), reason: phrase(96), then: phrase(68).optional(), grouping: grouping.optional(),
});
const scene = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common, kind: z.literal(Scene.Interaction), body: phrase(130).optional(),
    images: z.array(z.strictObject({
      asset: z.string().refine(validMetricKey), alt: phrase(180), caption: phrase(48).optional(),
    })).max(2).default([]),
  }),
  z.strictObject({
    ...common, kind: z.literal(Scene.Practice), reveal: phrase(64), answerNotes: phrase(560),
    cases: z.array(example).min(2).max(3),
  }),
  z.strictObject({
    ...common, kind: z.literal(Scene.Itinerary), from: clock, until: clock,
    items: z.array(z.strictObject({ minutes: z.int().positive().max(1440), title: phrase(32), body: phrase(64).optional() })).min(2).max(4),
  }),
  z.strictObject({
    ...common, kind: z.literal(Scene.Request), items: z.array(item).min(1).max(2), next: item, pending: item,
  }),
]);

// Reuse the validator's field names for both planning and repair. Keep help compact enough for a tool response.
const nesting = {
  [Scene.Practice]: 'cases[]: title, prompt, action, reason. Optional followUp, then, grouping. Put the answer in answerNotes.',
  [Scene.Itinerary]: 'Each items[] entry needs minutes and title. Optional body belongs inside that entry. Use HH:MM for from and until.',
  [Scene.Request]: 'Use title and body inside each items[] entry, next and pending.',
  [Scene.Interaction]: 'Use body for a text prompt or images[] with asset, alt and optional caption. Put credits in source.',
};
export const sceneFormats = new Map(scene.options.map(option => {
  const kind = option.shape.kind.value;
  const fields = Object.entries(option.shape);
  const required = fields.filter(([, field]) => !field.isOptional()).map(([key]) => key);
  const optional = fields.filter(([, field]) => field.isOptional()).map(([key]) => key);
  return [kind, { required, optional, details: nesting[kind] }] as const;
}));

function minutes(text: string) {
  const [hours, mins] = text.split(':').map(Number);
  return hours * 60 + mins;
}
const stamp = (n: number) => [Math.floor(n / 60), n % 60].map(p => String(p).padStart(2, '0')).join(':');
const compact = (s: string) => s.normalize('NFKC').replace(/[\s。！？!?]/g, '').toLowerCase();

/** Expand authored scenes to ordinary pages before pagination, styling or template matching. */
export function expandScenes(input: unknown, ctx: z.RefinementCtx): unknown {
  if (!Array.isArray(input)) return input;
  return input.flatMap((entry, i) => {
    if (!entry || !Object.values(Scene).includes(entry.kind)) return [entry];
    const result = scene.safeParse(entry);
    if (!result.success) {
      for (const error of result.error.issues.slice(0, 4)) {
        const hint = sceneFormats.get(entry.kind);
        const message = hint && error.code === 'unrecognized_keys'
          ? error.message + '. ' + entry.kind + ': ' + hint.details : error.message;
        ctx.addIssue({ code: 'custom', path: [i, ...error.path], message });
      }
      return [];
    }
    const s = result.data;
    const { id, title, notes, kicker, source } = s;
    const page = { id, title, notes, kicker, source };
    if (s.kind === Scene.Interaction) {
      const [first, alongside] = s.images;
      const common = { ...page, role: PageRole.Audience, body: s.body };
      if (!first) {
        if (!s.body) ctx.addIssue({ code: 'custom', path: [i], message: 'Give the audience a short action or an image to inspect.' });
        return [{ ...common, kind: Kind.Section }];
      }
      const { caption, ...image } = first;
      return [{ ...common, kind: Kind.Photo, image, caption, alongside }];
    }
    if (s.kind === Scene.Request) {
      return [{ ...page, kind: Kind.Structure, role: PageRole.Request, items: [...s.items, s.next, s.pending] }];
    }
    if (s.kind === Scene.Itinerary) {
      let cursor = minutes(s.from);
      const items = s.items.map(item => {
        const start = cursor;
        cursor += item.minutes;
        return { title: stamp(start) + '–' + stamp(cursor), body: [item.title, item.body].filter(Boolean).join('\n') };
      });
      if (cursor !== minutes(s.until)) {
        ctx.addIssue({ code: 'custom', path: [i], message: 'Durations must exactly fill the same-day interval. Do not count the end as an activity.' });
      }
      return [{ ...page, kind: Kind.Timeline, role: PageRole.Schedule, items }];
    }
    if (new Set(s.cases.map(c => compact(c.title))).size !== s.cases.length) {
      ctx.addIssue({ code: 'custom', path: [i], message: 'Use a distinct title for every exercise.' });
    }
    const questions = s.cases.map(c => ({ title: c.title, body: [c.prompt, c.followUp].filter(Boolean).join('\n') }));
    const before = [title, notes, kicker, source, ...questions.flatMap(c => [c.body, c.title])].filter(Boolean).map(v => compact(v!));
    for (const c of s.cases) {
      if (c.followUp && !c.then) {
        ctx.addIssue({ code: 'custom', path: [i], message: 'Complete the follow-up with a then action on the answer slide.' });
      }
      if ([c.action, c.reason, c.then].some(line => line && compact(line).length >= 6 && before.some(t => t.includes(compact(line))))) {
        ctx.addIssue({ code: 'custom', path: [i], message: 'Keep the solution out of the prompt and question notes.' });
      }
    }
    return [
      { ...page, kind: Kind.Compare, role: PageRole.Question, items: questions },
      { kind: Kind.Compare, role: PageRole.Answer, id: id && id + '_answer', title: s.reveal, notes: s.answerNotes, source,
        items: s.cases.map(c => ({ title: c.action, body: [c.reason, c.then].filter(Boolean).join('\n'),
          ...(c.grouping && { grouping: c.grouping }) })) },
    ];
  });
}
