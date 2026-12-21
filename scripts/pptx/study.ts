import { randomInt, randomUUID } from 'node:crypto';

import { z } from 'zod';

export const Group = { Business: 'business', Sales: 'sales', Teaching: 'teaching', Visual: 'visual', Reuse: 'reuse' } as const;
export const Reviewer = { Business: 'business', Design: 'design', Speaker: 'speaker' } as const;
export const TrialStage = { Pilot: 'pilot', Full: 'full', Practice: 'practice' } as const;
export const Choice = { Left: 'A', Right: 'B', Tie: 'tie' } as const;
export const Result = { Win: 'win', Loss: 'loss', Tie: 'tie' } as const;
const quotas = { [Group.Business]: [12, 3], [Group.Sales]: [8, 2], [Group.Teaching]: [6, 1], [Group.Visual]: [6, 2], [Group.Reuse]: [8, 2] };
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const material = z.strictObject({
  label: z.string().trim().min(1).max(64), file: z.string().regex(/\.(?:png|txt)$/i),
  reviewed: z.literal(true), sha256: fingerprint,
});
const duration = z.number().positive().finite();
const arm = z.strictObject({
  file: z.string().min(1).optional(), conditions: fingerprint, success: z.boolean(),
  severe: z.int().nonnegative(), editable: z.int().nonnegative(), edited: z.int().nonnegative(),
  attempts: z.int().positive(), cost: z.number().finite().nonnegative().optional(),
  previewSeconds: duration.optional(), totalSeconds: duration.optional(),
}).refine(a => a.edited <= a.editable && (!a.success || Boolean(a.file))
  && (a.previewSeconds === undefined || a.totalSeconds === undefined || a.totalSeconds >= a.previewSeconds));
const trial = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/), project: fingerprint, group: z.enum(Group), holdout: z.boolean(),
  task: z.string().trim().min(1).max(600), revision: z.string().trim().min(1).max(600),
  materials: z.array(material).max(10).optional(),
  timed: z.boolean().default(false), baseline: arm, candidate: arm,
});
const scores = z.strictObject({ content: z.int().min(0).max(30), accuracy: z.int().min(0).max(25),
  design: z.int().min(0).max(25), editing: z.int().min(0).max(20), seconds: duration });
export const ballot = z.strictObject({
  code: z.uuid(), reviewer: z.enum(Reviewer), identity: fingerprint, preferred: z.enum(Choice),
  A: scores.nullable(), B: scores.nullable(),
});
export const protocol = z.strictObject({
  stage: z.enum(TrialStage), trials: z.array(trial).min(1).max(40),
  sealedByCustodian: z.boolean().optional(), testedEnvironments: z.array(fingerprint).max(12).optional(),
  repeats: z.array(z.strictObject({ id: z.string(), results: z.tuple([z.boolean(), z.boolean(), z.boolean()]) })).max(6).optional(),
});
export type Trial = z.infer<typeof trial>;
export type Ballot = z.infer<typeof ballot>;
const assignment = z.strictObject({
  id: z.string(), code: z.uuid(), reviewer: z.enum(Reviewer), candidate: z.enum([Choice.Left, Choice.Right]),
});
export type Pair = z.infer<typeof assignment>;
export interface Study { protocol: z.infer<typeof protocol>; pairs: Pair[] }

function validateProtocol(input: unknown) {
  const plan = protocol.parse(input);
  const projects = new Map<string, boolean>(), ids = new Set<string>();
  for (const item of plan.trials) {
    if (ids.has(item.id) || item.baseline.conditions !== item.candidate.conditions) throw new Error('Duplicate task or unmatched test conditions.');
    if (projects.has(item.project) && projects.get(item.project) !== item.holdout) throw new Error('Development and holdout projects overlap.');
    ids.add(item.id);
    projects.set(item.project, item.holdout);
  }
  if (plan.stage !== TrialStage.Practice) for (const group of Object.values(Group)) {
    const groupTrials = plan.trials.filter(t => t.group === group);
    const [count, reserved] = plan.stage === TrialStage.Full ? quotas[group] : [group === Group.Business || group === Group.Visual ? 3 : 0, 0];
    if (groupTrials.length !== count || groupTrials.filter(t => t.holdout).length !== reserved) throw new Error('Wrong trial or holdout count for ' + group);
  }
  if (plan.repeats && (new Set(plan.repeats.map(r => r.id)).size !== plan.repeats.length || plan.repeats.some(r => !ids.has(r.id)))) {
    throw new Error('Invalid stability sample.');
  }
  return plan;
}

/** Keep the key with the coordinator. Give each reviewer a fresh, independently randomized packet. */
export function assignReviewers(input: unknown): Study {
  const plan = validateProtocol(input);
  return { protocol: plan, pairs: plan.trials.flatMap(t => Object.values(Reviewer).map(reviewer => ({
    id: t.id, code: randomUUID(), reviewer, candidate: randomInt(2) ? Choice.Left : Choice.Right,
  }))) };
}

function median(items: number[]) {
  if (!items.length) return null;
  const sorted = items.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((items.length - 1) / 2)] + sorted[Math.floor(items.length / 2)]) / 2;
}
const mean = (items: number[]) => items.length ? items.reduce((a, b) => a + b, 0) / items.length : null;
const pass = (a: Trial['candidate']) => a.success && !a.severe && a.editable === a.edited;
const total = (score: Ballot['A']) => score && score.content + score.accuracy + score.design + score.editing;

export function assessStudy(study: Study, data: unknown) {
  const plan = validateProtocol(study.protocol);
  const ballots = z.array(ballot).max(120).parse(data);
  const key = z.array(assignment).max(120).parse(study.pairs);
  const pairs = new Map(key.map(p => [p.code, p]));
  if (pairs.size !== plan.trials.length * 3 || pairs.size !== key.length || new Set(ballots.map(b => b.code)).size !== ballots.length) {
    throw new Error('Incomplete randomization key or duplicate submissions.');
  }
  if (ballots.some(b => !pairs.has(b.code))) throw new Error('Unknown ballot.');
  const results = plan.trials.map(t => {
    const assignments = key.filter(p => p.id === t.id);
    if (assignments.length !== 3 || new Set(assignments.map(p => p.reviewer)).size !== 3) throw new Error('Missing reviewer role.');
    const rows = ballots.filter(b => pairs.get(b.code)?.id === t.id);
    if (new Set(rows.map(b => b.identity)).size !== rows.length) throw new Error('Three independent reviewers are required.');
    const votes = rows.map(row => {
      const pair = pairs.get(row.code)!;
      if (pair.reviewer !== row.reviewer) throw new Error('A ballot is assigned to a different reviewer role.');
      const left = pair.candidate === Choice.Left;
      const candidate = left ? row.A : row.B, baseline = left ? row.B : row.A;
      if (Boolean(candidate) !== Boolean(t.candidate.file) || Boolean(baseline) !== Boolean(t.baseline.file)) throw new Error('Scores and available decks disagree.');
      if (row.preferred !== Choice.Tie && !row[row.preferred]) throw new Error('Cannot select an undelivered deck.');
      return {
        result: row.preferred === Choice.Tie ? Result.Tie : row.preferred === pair.candidate ? Result.Win : Result.Loss,
        candidate, baseline,
      };
    });
    const complete = votes.length === 3, success = pass(t.candidate), baselineSuccess = pass(t.baseline);
    const majority = (result: typeof Result[keyof typeof Result]) => votes.filter(v => v.result === result).length >= 2;
    const result = !complete ? null : !success && !baselineSuccess ? Result.Tie : !success ? Result.Loss
      : majority(Result.Win) ? Result.Win : baselineSuccess && majority(Result.Loss) ? Result.Loss : Result.Tie;
    return { id: t.id, group: t.group, holdout: t.holdout, success, baselineSuccess, result, votes };
  });
  const tally = (subset: typeof results) => ({
    count: subset.length, usable: subset.filter(t => t.success).length, wins: subset.filter(t => t.result === Result.Win).length,
    ties: subset.filter(t => t.result === Result.Tie).length, losses: subset.filter(t => t.result === Result.Loss).length,
    pending: subset.filter(t => !t.result).length,
  });
  const overall = tally(results), holdout = tally(results.filter(r => r.holdout));
  const groups = Object.fromEntries(Object.values(Group).map(group => [group, tally(results.filter(t => t.group === group))]));
  const matched = results.flatMap(r => r.result && r.success && r.baselineSuccess ? r.votes.filter(v => v.baseline && v.candidate) : []);
  const before = median(matched.map(v => v.baseline!.seconds)), after = median(matched.map(v => v.candidate!.seconds));
  const saved = before && after ? 1 - after / before : null;
  const timed = plan.trials.filter(t => t.timed);
  const preview = timed.flatMap(t => t.candidate.previewSeconds ?? []), delivery = timed.flatMap(t => t.candidate.totalSeconds ?? []);
  const p50 = median(preview), p90 = delivery.sort((a, b) => a - b)[Math.ceil(delivery.length * 0.9) - 1] ?? null;
  const cost = (entries: Trial['candidate'][]) => {
    const delivered = entries.filter(pass).length;
    if (!delivered || entries.some(a => a.cost === undefined)) return null;
    return entries.reduce((sum, item) => sum + item.cost!, 0) / delivered;
  };
  const currentCost = cost(plan.trials.map(t => t.candidate)), previousCost = cost(plan.trials.map(t => t.baseline));
  const ratio = previousCost && currentCost !== null ? currentCost / previousCost : null;
  const gates = {
    ballots: !overall.pending, severe: plan.trials.every(t => !t.candidate.severe),
    editable: plan.trials.every(t => t.candidate.edited === t.candidate.editable) && plan.trials.some(t => t.candidate.editable > 0),
    pilot: overall.usable === 6 && groups.business.wins >= 2 && groups.visual.wins >= 2,
    usable: overall.usable >= 36, wins: overall.wins >= 26, sealed: holdout.wins >= 6 && !!plan.sealedByCustodian,
    categories: groups.business.wins >= 6 && groups.visual.wins >= 3,
    revision: saved !== null && saved + 1e-9 >= 0.3, cost: ratio !== null && ratio <= 1.3,
    speed: !!timed.length && preview.length === timed.length && delivery.length === timed.length && p50 !== null && p50 <= 30 && p90 <= 180,
    environments: new Set(plan.testedEnvironments).size >= 2, repeatsRecorded: plan.repeats?.length === 6,
  };
  const common = gates.ballots && gates.severe && gates.editable;
  const eligible = plan.stage === TrialStage.Pilot ? common && gates.pilot : plan.stage === TrialStage.Full && common
    && gates.usable && gates.wins && gates.sealed && gates.categories && gates.revision && gates.cost && gates.speed && gates.environments && gates.repeatsRecorded;
  return { stage: plan.stage, eligible, gates, overall, groups, holdout, missingBallots: pairs.size - ballots.length,
    medianBefore: before, medianAfter: after, revisionTimeSaved: saved, matchedChanges: matched.length,
    meanScore: { baseline: mean(matched.map(v => total(v.baseline)!)), candidate: mean(matched.map(v => total(v.candidate)!)) },
    p50, p90, costPerSuccessRatio: ratio, repeats: plan.repeats ?? [],
    repeatFailures: plan.repeats?.flatMap(r => r.results).filter(pass => !pass).length ?? null,
    results: results.map(({ id, success, result }) => ({ id, success, result })) };
}
