import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudRowSpacing, conversationRowSpacing } from '../entry/src/main/ets/model/ConversationMessageSpacing.ts';

const message = (role, runId) => ({section:'messages', role, runId});
const insets = rows => rows.map((_, index) => {
  const {top, bottom} = cloudRowSpacing(rows, index);
  return [top, bottom];
});

test('desktop user, assistant, untyped and other roles use Android transcript insets', () => {
  assert.deepEqual(conversationRowSpacing('user'), {top:18, bottom:14});
  assert.deepEqual(conversationRowSpacing('assistant'), {top:10, bottom:22});
  assert.deepEqual(conversationRowSpacing(), {top:10, bottom:10});
  assert.deepEqual(conversationRowSpacing('system'), {top:10, bottom:14});
});

test('cloud process, activity and answers group within the run and preserve question spacing', () => {
  const rows = [
    message('user', 'a'), {section:'process', runId:'a'}, message('assistant', 'a'),
    message('user', 'b'), {section:'activity', runId:'b'}, message('assistant', 'b'),
    {section:'questions', runId:'b'}
  ];
  assert.deepEqual(insets(rows), [[18,14],[10,0],[2,22],[18,14],[10,0],[8,22],[10,10]]);
});

test('cloud artifacts and responses with a missing run ID may group, distinct known runs start fresh', () => {
  const rows = [
    message('assistant', 'a'), message('assistant', 'b'), {section:'artifacts'},
    {section:'activity', runId:'c'}, {section:'notice', runId:'c'}, message('assistant', 'c')
  ];
  assert.deepEqual(insets(rows), [[10,22],[10,0],[8,0],[8,22],[10,10],[10,22]]);
});
