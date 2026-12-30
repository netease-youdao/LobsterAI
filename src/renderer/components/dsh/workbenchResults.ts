import { type PluginPanel, PluginResultKind, validPluginPanel } from '../../../shared/dshEngine/pluginPanel';
import { ViewCard } from '../../../shared/dshEngine/viewCard';
import type { AssistantTurnItem } from '../cowork/messageDisplayUtils';

// Presentation hints only. No plugin ownership, execution permission or editor
// grant is inferred from the tool name. The DSH session hydrates its own cards.
export { PluginResultKind as WorkbenchResultKind };
interface ResultCard {
  kind: PluginResultKind;
  title: string;
  panel: PluginPanel;
}

const DESIGN_TOOLS = new Set([
  'openpencil_new', 'openpencil_render', 'design_render', 'openpencil_pipeline_begin',
  'openpencil_pipeline_inspect', 'openpencil_pipeline_batch', 'openpencil_pipeline_finish',
]);
const GAME_TOOLS = new Set([
  'game_studio_create', 'game_studio_build', 'game_studio_generate_asset',
  'game_studio_apply_asset', 'game_studio_revert_asset', 'game_studio_export', 'game_studio_publish',
]);

export function workbenchResults(items: readonly AssistantTurnItem[]) {
  const results = new Map<string, ResultCard>();
  const title = (value: unknown) => typeof value === 'string'
    ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 128) : '';
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const { toolUse, toolResult } = item.group;
    if (!toolResult || toolResult.metadata?.isError || toolResult.metadata?.error) continue;
    const name = toolUse.metadata?.toolName ?? '';
    const input = toolUse.metadata?.toolInput;
    const callId = toolUse.metadata?.toolUseId || toolResult.metadata?.toolUseId;
    const seq = toolUse.metadata?.seq;
    const add = (kind: PluginResultKind, label: string, key: string) => {
      const panel: PluginPanel = { source: kind };
      if (kind !== PluginResultKind.Game && callId) {
        panel.callId = callId;
        if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0) panel.seq = seq;
      }
      results.set(kind + ':' + key, { kind, title: label, panel });
    };
    // Multiple edits of a document in one turn share its last successful card.
    // Distinct files with identical basenames and distinct views remain addressable.
    if (DESIGN_TOOLS.has(name)) {
      const path = typeof input?.path === 'string' ? input.path : '';
      add(PluginResultKind.Design, title(path.split(/[\\/]/).pop()), path || callId || toolUse.id);
    }
    if (GAME_TOOLS.has(name)) add(PluginResultKind.Game, title(input?.title), '');
    // An unrelated plugin can also register show_view. Follow the same
    // ownership marker as the client, never infer it from assistant text.
    if (name === ViewCard.Tool && toolResult.metadata?.viewOwner === ViewCard.Owner) {
      add(PluginResultKind.View, title(input?.title), callId || toolUse.id);
    }
  }
  return Array.from(results.values());
}

export function pluginCards(items: readonly AssistantTurnItem[]) {
  return workbenchResults(items).filter(card => validPluginPanel(card.panel));
}

export function workbenchResultKind(items: readonly AssistantTurnItem[]): PluginResultKind | undefined {
  const results = workbenchResults(items);
  return results.find(item => item.kind === PluginResultKind.Design)?.kind ?? results[0]?.kind;
}
