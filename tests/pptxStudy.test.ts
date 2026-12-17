import { expect, test } from 'vitest';

import { assessStudy, assignReviewers, Choice, Group, Result, Reviewer, type Study, TrialStage } from '../scripts/pptx/study';

const fingerprint = (n: number) => String(n).padStart(64, '0');
const arm = { file: 'test.pptx', conditions: fingerprint(1), attempts: 1, success: true, severe: 0, editable: 1,
  edited: 1, cost: 1, previewSeconds: 15, totalSeconds: 48 };
function trial(i: number, group: typeof Group[keyof typeof Group], holdout = false) {
  return { id: 'P' + i, project: fingerprint(i), group, holdout, timed: group === Group.Business,
    task: '列出数据', revision: '更正一条记录', baseline: { ...arm }, candidate: { ...arm } };
}
const six = () => ({ stage: TrialStage.Pilot, trials: Array.from({ length: 6 }, (_, i) => trial(i, i < 3 ? Group.Business : Group.Visual)) });
function votes(study: Study) {
  const score = { content: 24, accuracy: 20, design: 20, editing: 16, seconds: 100 };
  return study.pairs.map(p => ({
    code: p.code, reviewer: p.reviewer, preferred: p.candidate, identity: fingerprint(Object.values(Reviewer).indexOf(p.reviewer)),
    A: { ...score, seconds: p.candidate === Choice.Left ? 70 : 100 }, B: { ...score, seconds: p.candidate === Choice.Right ? 70 : 100 },
  }));
}

test('partial voting, duplicate reviewers, unsafe files and mismatched inputs cannot open the pilot', () => {
  const study = assignReviewers(six()), data = votes(study);
  const empty = assessStudy(study, []);
  expect(empty).toMatchObject({ eligible: false, missingBallots: 18, overall: { pending: 6, wins: 0 } });
  expect(assessStudy(study, data).eligible).toBe(true);
  expect(assessStudy(study, data.slice(1)).eligible).toBe(false);
  expect(() => assessStudy(study, [...data, data[0]])).toThrow('duplicate');
  expect(() => assessStudy(study, data.map((b, i) => i ? b : { ...b, identity: data[1].identity }))).toThrow('independent');
  study.protocol.trials[2].candidate.severe = 1;
  expect(assessStudy(study, data)).toMatchObject({ eligible: false, overall: { losses: 1 } });
  study.protocol.trials[2].candidate.conditions = fingerprint(999);
  expect(() => assessStudy(study, data)).toThrow('conditions');
});

test('two matching votes decide a complete task. Practice data is never a release signal', () => {
  const study = assignReviewers({ ...six(), stage: TrialStage.Practice });
  const data = votes(study);
  const v = data.map((b, i) => i !== 1 ? b : { ...b, preferred: Choice.Tie });
  v[2].preferred = v[2].preferred === Choice.Right ? Choice.Left : Choice.Right;
  const result = assessStudy(study, v);
  expect(result.eligible).toBe(false);
  expect(result.results[0].result).toBe(Result.Tie);
  expect(result.overall).toMatchObject({ ties: 1, wins: 5 });
});

test('rejects altered keys, unknown roles and votes for missing deliveries', () => {
  const study = assignReviewers(six()), data = votes(study);
  const damaged = structuredClone(study);
  damaged.pairs[0].candidate = Choice.Tie as typeof Choice.Left;
  expect(() => assessStudy(damaged, data)).toThrow();
  const missing = study.protocol.trials[0].candidate;
  missing.success = false;
  delete missing.file;
  const cast = data.map((b, i) => i < 3 ? { ...b, [b.preferred]: null } : b);
  expect(() => assessStudy(study, cast)).toThrow('undelivered');
  const baseline = study.protocol.trials[0].baseline;
  baseline.success = false;
  delete baseline.file;
  const both = data.map((b, i) => i < 3 ? { ...b, preferred: Choice.Tie, A: null, B: null } : b);
  expect(assessStudy(study, both).results[0]).toMatchObject({ result: Result.Tie, success: false });
});

test('full test uses fixed group quotas and project isolation, plus measured time, cost, conditions and independent holdouts', () => {
  let next = 0;
  const trials = Object.values(Group).flatMap((group, i) =>
    Array.from({ length: [12, 8, 6, 6, 8][i] }, (_, j) => trial(++next, group, j < [3, 2, 1, 2, 2][i])));
  const plan = { stage: TrialStage.Full, trials, sealedByCustodian: true, testedEnvironments: [fingerprint(1), fingerprint(2)],
    repeats: trials.slice(0, 6).map(t => ({ id: t.id, results: [true, true, true] })) };
  const study = assignReviewers(plan);
  const data = votes(study);
  expect(assessStudy(study, data)).toMatchObject({ eligible: true, holdout: { count: 10, wins: 10 }, costPerSuccessRatio: 1,
    medianBefore: 100, medianAfter: 70, matchedChanges: 120 });
  study.protocol.sealedByCustodian = false;
  delete study.protocol.trials[0].candidate.cost;
  expect(assessStudy(study, data)).toMatchObject({ eligible: false, gates: { cost: false, sealed: false } });
  trials[0].project = trials[3].project;
  expect(() => assignReviewers(plan)).toThrow('overlap');
});

test('only explicitly reviewed text and images with fingerprints are eligible for reviewer packets', () => {
  const base = six();
  const material = { label: '受控文本', reviewed: true, file: 'sample.txt', sha256: fingerprint(4) };
  const withFile = (entry: typeof material) => assignReviewers({
    ...base, trials: base.trials.map(t => ({ ...t, materials: [entry] })),
  });
  expect(withFile(material).protocol.trials[0].materials).toEqual([material]);
  expect(withFile({ ...material, file: 'drawing.PNG' }).protocol.trials[0].materials?.[0].label).toBe('受控文本');
  expect(() => withFile({ ...material, file: 'sheet.xlsm' })).toThrow();
  expect(() => withFile({ ...material, reviewed: false })).toThrow();
  expect(() => withFile({ ...material, sha256: '' })).toThrow();
});
