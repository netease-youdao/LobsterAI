import { expect, test } from 'vitest';

import type { AssistantTurnItem } from '../cowork/messageDisplayUtils';
import { WorkbenchResultKind, workbenchResultKind } from './workbenchResults';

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

test('offers a history link only for completed plugin presentations', () => {
  expect(workbenchResultKind([item('openpencil_new')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('read'), item('game_studio_build')])).toBe(WorkbenchResultKind.Game);
  expect(workbenchResultKind([item('game_studio_build'), item('openpencil_render')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('design_render')])).toBe(WorkbenchResultKind.Design);
  expect(workbenchResultKind([item('game_studio_create', true), item('openpencil_new', false, true)])).toBeUndefined();
  expect(workbenchResultKind([item('openpencil_new_clone'), item('other')])).toBeUndefined();
});
