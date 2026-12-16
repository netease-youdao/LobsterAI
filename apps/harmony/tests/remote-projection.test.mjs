import assert from 'node:assert/strict';
import test from 'node:test';
import { negotiateProjection } from '../entry/src/main/ets/model/RemoteProjection.ts';

const replies = 'reply_content_v1';
const questions = 'question_response_v1';
const credits = 'task_credits_v1';
const cases = [
  ['prefer the highest supported version', [4, 6, 5], [questions, credits, replies], 6],
  ['fall back without credits', [4, 6, 5], [questions, replies], 5],
  ['use v4 without questions', [4, 5, 6], [credits, replies], 4],
  ['require the version to be offered', [6], [questions, replies], null],
  ['allow standalone v5', [5], [questions], 5],
  ['reject an unknown version', [7], [questions, replies, credits], null],
  ['reject missing capabilities', [4, 5, 6], [], null],
];
for (const [name, versions, capabilities, expected] of cases) {
  test(name, () => assert.equal(negotiateProjection(versions, capabilities), expected));
}
