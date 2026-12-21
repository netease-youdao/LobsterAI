import { randomUUID } from 'node:crypto';

import { expect, test } from 'vitest';

import { assessFollowup, Blocker, followupForm, Incident, Progress } from '../scripts/pptx/followup';
import { PptPath } from '../src/shared/pptCreation/authoring';

const start = '2026-12-01T10:00:00+08:00', end = '2026-12-08T02:00:00Z';
function sample() {
  const delivery = (path: PptPath, deliveredAt = start) => ({ id: randomUUID(), consent: true, deliveredAt, path });
  const deliveries = [delivery(PptPath.New), delivery(PptPath.New), delivery(PptPath.New), delivery(PptPath.Revision, end)];
  const answers = deliveries.slice(0, 2).map((d, i) => ({
    id: d.id, consent: true, observedAt: end, progress: i ? Progress.Opened : Progress.SavedCopy, reason: i ? Blocker.Layout : Blocker.None,
  }));
  return { cohort: { deliveries, asOf: end }, answers };
}

test('reports all mature consented deliveries, nonresponse and respondent rates separately by path', () => {
  const { cohort, answers } = sample();
  const result = assessFollowup(cohort, answers);
  expect(result.pause).toEqual([]);
  expect(result.paths.find(r => r.path === PptPath.New)).toMatchObject({
    mature: 3, responses: 2, unknown: 1, coverage: 2 / 3, counts: { opened: 2, edited: 1, savedCopy: 1 },
    confirmedOfMature: { savedCopy: 1 / 3 }, amongRespondents: { savedCopy: 1 / 2 }, reasons: { layout: 1 },
  });
  expect(result.paths.find(r => r.path === PptPath.Revision)).toMatchObject({ pending: 1, mature: 0, coverage: null });
  expect(result.paths.find(r => r.path === PptPath.Template)).toMatchObject({ deliveries: 0, amongRespondents: { savedCopy: null } });
  expect(JSON.stringify(result)).not.toContain(answers[0].id);
});

test('reports incidents immediately for only the affected path, without recording a premature usage outcome', () => {
  const { cohort, answers } = sample();
  const urgent = { id: cohort.deliveries[3].id, consent: true, observedAt: end, incident: Incident.Disclosure };
  const result = assessFollowup(cohort, [urgent, urgent, ...answers]);
  expect(result.pause).toEqual([PptPath.Revision]);
  expect(result.paths.find(r => r.pause)).toMatchObject({ responses: 0, incidents: { disclosure: 1 } });
  expect(() => assessFollowup(cohort, [{ ...answers[0], ...urgent }])).toThrow('seven-day');
  expect(() => assessFollowup(cohort, [{ ...answers[0], observedAt: '2026-12-08T01:59:59Z' }])).toThrow('seven-day');
});

test('rejects identifying fields, invalid consent, dates, repeated codes and inconsistent answers', () => {
  const { cohort, answers } = sample();
  for (const extra of [{ consent: false }, { name: 'private' }, { observedAt: '2026-12-10T03:00:00Z' }, { id: randomUUID() },
    { reason: undefined }, { progress: undefined }, { observedAt: 'today' }]) {
    expect(() => assessFollowup(cohort, [{ ...answers[0], ...extra }])).toThrow();
  }
  expect(() => assessFollowup(cohort, [...answers, answers[1]])).toThrow('Duplicate');
  expect(() => assessFollowup({ ...cohort, deliveries: [...cohort.deliveries, cohort.deliveries[0]] }, [])).toThrow('duplicate');
  expect(() => assessFollowup({ ...cohort, deliveries: [{ ...cohort.deliveries[1], consent: false }] }, [])).toThrow();
  expect(followupForm()).toContain("default-src 'none'");
  expect(followupForm()).not.toMatch(/https?:|fetch\(|localStorage|XMLHttpRequest/);
});
