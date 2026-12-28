import {
  PRODUCT_COMMANDS,
  type WorkbenchCommand,
  workbenchCommandName,
} from '../../../shared/dshEngine/workbenchCommands';

const Compact = 'compact';

export function normalizeSlashPrefix(text: string, caret: number): string {
  return caret > 0 && text.startsWith('、') ? '/' + text.slice(1) : text;
}

export function slashQuery(value: string): string | null {
  return /^\/([a-z][a-z0-9_-]*)?$/u.test(value) ? value.slice(1) : null;
}

export function isPluginLine(value: string) {
  return value === '/' || !!workbenchCommandName(value);
}

export function filterSlashCommands(entries: WorkbenchCommand[], query: string, t: (key: string) => string) {
  const labels = ['coworkPlanMode', 'coworkGoal', 'coworkBtwWindowTitle'];
  const local = PRODUCT_COMMANDS.map((name, i) => ({ name, description: t(labels[i]), native: false }));
  // Prefer installed plugins before the built-in compaction command.
  const native = entries.map(item => ({ ...item, native: true }));
  const ordered = native.sort((a, b) => Number(a.name === Compact) - Number(b.name === Compact))
    .map(item => item.name === Compact ? { ...item, description: t('coworkContextCompactAction') } : item);
  return [...ordered, ...local].filter(item => item.name.includes(query))
    .sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)));
}
