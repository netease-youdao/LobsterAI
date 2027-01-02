import { expect, test } from 'vitest';

import type { AssistantTurnItem } from '../cowork/messageDisplayUtils';
import { pluginCards, WorkbenchResultKind, workbenchResultKind, workbenchResults } from './workbenchResults';

const item = (toolName: string, failed = false, pending = false): AssistantTurnItem => ({
  type: 'tool_group',
  group: {
    type: 'tool_group',
    toolUse: { id: 'use', type: 'tool_use', timestamp: 1, content: '', metadata: { toolName } },
    toolResult: pending ? null : {
      id: 'result', type: 'tool_result', timestamp: 2, content: '', metadata: { isError: failed },
    },
  },
});

test('requires the Deep View result marker, filters errors and never exposes project directories', () => {
  const view = item('show_view');
  const design = item('openpencil_new');
  if (view.type !== 'tool_group' || !view.group.toolResult || design.type !== 'tool_group') throw new Error('fixture');
  expect(workbenchResultKind([view])).toBeUndefined();
  view.group.toolUse.metadata!.toolInput = { title: '交付\n检查' };
  view.group.toolResult.metadata = { viewOwner: 'deep-view' };
  design.group.toolUse.metadata!.toolInput = { path: '/home/private/review.op' };
  expect(workbenchResults([view, design]).map(({ title }) => title)).toEqual(['交付 检查', 'review.op']);
  expect(pluginCards([view, design])).toEqual([]);
  const rich = (name: string, toolUseId: string, path?: string) => {
    const row = item(name);
    if (row.type !== 'tool_group' || !row.group.toolResult) throw new Error('fixture');
    row.group.toolUse.metadata = { toolName: name, toolUseId, seq: 23, toolInput: { path } };
    row.group.toolResult.metadata = { viewOwner: 'deep-view' };
    return row;
  };
  const cards = pluginCards([
    rich('show_view', 'one'), rich('show_view', 'two'), rich('openpencil_new', 'old', '/a/review.op'),
    rich('openpencil_render', 'other', '/b/review.op'), rich('openpencil_render', 'new', '/a/review.op'),
  ]);
  expect(cards.map(card => card.panel.callId)).toEqual(['one', 'two', 'new', 'other']);
  expect(cards.every(card => card.panel.seq === 23)).toBe(true);
  expect(JSON.stringify(cards)).not.toContain('/a/');
  view.group.toolResult.metadata.isError = true;
  expect(workbenchResultKind([view])).toBeUndefined();
});

test('offers a history link only for completed plugin presentations', () => {
  expect(workbenchResultKind([item('openpencil_new')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('read'), item('game_studio_build')])).toBe(WorkbenchResultKind.Game);
  expect(workbenchResultKind([item('game_studio_build'), item('openpencil_render')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('design_render')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('game_studio_create', true), item('openpencil_new', false, true)])).toBeUndefined();
  expect(workbenchResultKind([item('openpencil_new_clone'), item('other')])).toBeUndefined();
});
