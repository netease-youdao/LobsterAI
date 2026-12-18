import type { AssistantTurnItem } from '../cowork/messageDisplayUtils';

// Presentation hints only. No plugin ownership, execution permission or editor
// grant is inferred from the tool name. The DSH session hydrates its own cards.
export const WorkbenchResultKind = { Design: 'design', Game: 'game' } as const;
export type WorkbenchResultKind = typeof WorkbenchResultKind[keyof typeof WorkbenchResultKind];

const DESIGN_TOOLS = new Set([
  'openpencil_new', 'openpencil_render', 'design_render', 'openpencil_pipeline_begin',
  'openpencil_pipeline_inspect', 'openpencil_pipeline_batch', 'openpencil_pipeline_finish',
]);
const GAME_TOOLS = new Set([
  'game_studio_create', 'game_studio_build', 'game_studio_generate_asset',
  'game_studio_apply_asset', 'game_studio_revert_asset', 'game_studio_export', 'game_studio_publish',
]);

export function workbenchResultKind(items: readonly AssistantTurnItem[]): WorkbenchResultKind | undefined {
  let found: WorkbenchResultKind | undefined;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const { toolUse, toolResult } = item.group;
    if (!toolResult || toolResult.metadata?.isError || toolResult.metadata?.error) continue;
    const name = toolUse.metadata?.toolName ?? '';
    if (DESIGN_TOOLS.has(name)) return WorkbenchResultKind.Design;
    if (GAME_TOOLS.has(name)) found = WorkbenchResultKind.Game;
  }
  return found;
}
